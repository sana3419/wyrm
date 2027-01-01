//go:build linux || darwin

package main

import (
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"sync"
	"syscall"

	"github.com/creack/pty"
)

type ptyUnix struct {
	srv       *server
	ch        string
	cmd       *exec.Cmd
	f         *os.File
	mu        sync.Mutex
	closed    bool
	closeOnce sync.Once
	done      chan struct{}
}

func openPty(s *server, ch, shell, cwd string, env []string, cols, rows int) (string, ptyImpl, error) {
	if shell == "" {
		shell = os.Getenv("SHELL")
	}
	if shell == "" {
		shell = "/bin/bash"
	}
	cmd := exec.Command(shell)
	cmd.Dir = cwd
	cmd.Env = append(env, "TERM=xterm-256color")
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: uint16(rows), Cols: uint16(cols)})
	if err != nil {
		return "", nil, err
	}
	p := &ptyUnix{srv: s, ch: ch, cmd: cmd, f: f, done: make(chan struct{})}
	go p.pump()
	go p.wait()
	return shell, p, nil
}

func (p *ptyUnix) pid() int { return p.cmd.Process.Pid }

func (p *ptyUnix) pump() {
	buf := make([]byte, 32<<10)
	for {
		n, err := p.f.Read(buf)
		if n > 0 {
			p.srv.emit("pty.data", p.ch, map[string]any{"data": encodeB64(buf[:n])})
		}
		if err != nil {
			return
		}
	}
}

func (p *ptyUnix) wait() {
	err := p.cmd.Wait()
	code := 0
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else {
			code = -1
		}
	}
	// Closing the master after the child exits flushes remaining output on
	// darwin; on linux reads already returned EIO.
	p.f.Close()
	p.srv.emit("pty.exit", p.ch, map[string]any{"code": code})
	p.srv.dropPty(p.ch)
	close(p.done)
}

func (p *ptyUnix) write(data []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return ef("ENOENT", "pty closed")
	}
	_, err := p.f.Write(data)
	return err
}

func (p *ptyUnix) resize(cols, rows int) error {
	return pty.Setsize(p.f, &pty.Winsize{Rows: uint16(rows), Cols: uint16(cols)})
}

func (p *ptyUnix) cwd() (string, error) {
	if runtime.GOOS == "darwin" {
		return "", nil
	}
	return os.Readlink("/proc/" + strconv.Itoa(p.cmd.Process.Pid) + "/cwd")
}

func (p *ptyUnix) close() {
	p.closeOnce.Do(func() {
		p.mu.Lock()
		p.closed = true
		p.mu.Unlock()
		// creack/pty sets Setsid; the child is its own group leader.
		_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGHUP)
		_ = p.cmd.Process.Kill()
		p.f.Close()
	})
}
