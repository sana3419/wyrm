package main

import (
	"io"
	"os"
	"os/exec"
	"sync"
	"time"
)

type execChan struct {
	ch       string
	owner    string
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	srv      *server
	mu       sync.Mutex
	killed   bool // explicit kill/cancel requested
	timedOut bool
	done     chan struct{}
	pumps    sync.WaitGroup
	exitOnce sync.Once
	finished bool
}

func (s *server) execRun(p paramObj, owner string) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	var cmd *exec.Cmd
	if argv, ok := p["argv"].(map[string]any); ok {
		file, _ := argv["file"].(string)
		if file == "" {
			return nil, einval("argv.file is required")
		}
		var args []string
		if raw, ok := argv["args"].([]any); ok {
			for _, a := range raw {
				s, ok := a.(string)
				if !ok {
					return nil, einval("argv.args must be strings")
				}
				args = append(args, s)
			}
		}
		// Structured argv: pass straight through, never through a shell.
		cmd = exec.Command(file, args...)
	} else if cmdStr := p.str("cmd"); cmdStr != "" {
		cmd = shellCommand(cmdStr)
	} else {
		return nil, einval("exec.run requires argv or cmd")
	}
	if cwd := p.str("cwd"); cwd != "" {
		cmd.Dir = cwd
	}
	if envObj, ok := p["env"].(map[string]any); ok {
		cmd.Env = os.Environ()
		for k, v := range envObj {
			if vs, ok := v.(string); ok {
				cmd.Env = append(cmd.Env, k+"="+vs)
			} else if v == nil {
				cmd.Env = append(cmd.Env, k+"=")
			}
		}
	}
	applyProcAttr(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, mapError(err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, mapError(err)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, mapError(err)
	}
	e := &execChan{ch: ch, owner: owner, cmd: cmd, stdin: stdin, srv: s, done: make(chan struct{})}
	e.pumps.Add(2)
	s.chMu.Lock()
	if _, exists := s.execs[ch]; exists {
		s.chMu.Unlock()
		return nil, ef("EEXIST", "exec channel already exists: %s", ch)
	}
	if _, exists := s.ptys[ch]; exists {
		s.chMu.Unlock()
		return nil, ef("EEXIST", "channel already in use by pty: %s", ch)
	}
	s.execs[ch] = e
	s.chMu.Unlock()

	if err := cmd.Start(); err != nil {
		s.dropExec(ch)
		return nil, mapError(err)
	}

	var timeout time.Duration
	if ms, ok := p.integer("timeoutMs"); ok && ms > 0 {
		timeout = time.Duration(ms) * time.Millisecond
	}
	if timeout > 0 {
		time.AfterFunc(timeout, func() {
			e.mu.Lock()
			if !e.finished && !e.killed {
				e.timedOut = true
				e.mu.Unlock()
				killProcessGroup(cmd)
			} else {
				e.mu.Unlock()
			}
		})
	}

	go e.pump("stdout", stdout)
	go e.pump("stderr", stderr)
	go e.wait()
	return map[string]any{"pid": cmd.Process.Pid}, nil
}

func (e *execChan) pump(stream string, r io.Reader) {
	defer e.pumps.Done()
	buf := make([]byte, 32<<10)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			e.srv.emit("exec.out", e.ch, map[string]any{
				"stream": stream,
				"data":   encodeB64(buf[:n]),
			})
		}
		if err != nil {
			return
		}
	}
}

func (e *execChan) wait() {
	err := e.cmd.Wait()
	// cmd.Wait closed the pipe read ends; wait for both pumps to flush their
	// final exec.out frames before announcing exec.exit.
	e.pumps.Wait()
	code := 0
	signal := ""
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
			signal = exitSignal(ee)
		} else {
			code = -1
		}
	}
	e.mu.Lock()
	e.finished = true
	timedOut := e.timedOut
	e.mu.Unlock()
	data := map[string]any{"code": code, "signal": signal}
	if timedOut {
		data["timeout"] = true
	}
	e.srv.emit("exec.exit", e.ch, data)
	e.srv.dropExec(e.ch)
	close(e.done)
}

func (s *server) dropExec(ch string) {
	s.chMu.Lock()
	delete(s.execs, ch)
	s.chMu.Unlock()
}

func (e *execChan) kill() {
	e.mu.Lock()
	e.killed = true
	e.mu.Unlock()
	killProcessGroup(e.cmd)
}

func (e *execChan) cancel() { e.kill() }

func (s *server) getExec(ch string) (*execChan, error) {
	s.chMu.Lock()
	e := s.execs[ch]
	s.chMu.Unlock()
	if e == nil {
		return nil, ef("ENOENT", "no exec channel: %s", ch)
	}
	return e, nil
}

func (s *server) execStdin(p paramObj) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	e, err := s.getExec(ch)
	if err != nil {
		return nil, err
	}
	data, err := p.bytes("data")
	if err != nil {
		return nil, err
	}
	if len(data) > maxChunk {
		return nil, ef("ETOOBIG", "stdin chunk exceeds %d bytes", maxChunk)
	}
	if len(data) > 0 {
		if _, err := e.stdin.Write(data); err != nil {
			return nil, mapError(err)
		}
	}
	if p.boolean("close") {
		_ = e.stdin.Close()
	}
	return map[string]any{"written": len(data)}, nil
}

func (s *server) execKill(p paramObj) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	e, err := s.getExec(ch)
	if err != nil {
		return nil, err
	}
	e.kill()
	return map[string]any{"killed": true}, nil
}

func (s *server) execList() any {
	s.chMu.Lock()
	list := make([]map[string]any, 0, len(s.execs))
	for ch, e := range s.execs {
		list = append(list, map[string]any{
			"ch":    ch,
			"pid":   e.cmd.Process.Pid,
			"owner": e.owner,
		})
	}
	s.chMu.Unlock()
	return map[string]any{"channels": list}
}
