package main

import (
	"os"
	"runtime"
)

// ptySession is the platform-neutral handle; impl is *ptyUnix or *ptyWin.
type ptySession struct {
	ch    string
	owner string
	impl  ptyImpl
}

type ptyImpl interface {
	pid() int
	write(data []byte) error
	resize(cols, rows int) error
	cwd() (string, error)
	close()
}

func (s *server) ptyOpen(p paramObj, owner string) (any, error) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" && runtime.GOOS != "windows" {
		return nil, ef("EUNSUPPORTED", "pty not supported on %s", runtime.GOOS)
	}
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	cols, rows := 80, 24
	if c, ok := p.integer("cols"); ok && c > 0 {
		cols = int(c)
	}
	if r, ok := p.integer("rows"); ok && r > 0 {
		rows = int(r)
	}
	env := os.Environ()
	if envObj, ok := p["env"].(map[string]any); ok {
		for k, v := range envObj {
			if vs, ok := v.(string); ok {
				env = append(env, k+"="+vs)
			}
		}
	}
	s.chMu.Lock()
	if _, exists := s.ptys[ch]; exists {
		s.chMu.Unlock()
		return nil, ef("EEXIST", "pty channel already exists: %s", ch)
	}
	if _, exists := s.execs[ch]; exists {
		s.chMu.Unlock()
		return nil, ef("EEXIST", "channel already in use by exec: %s", ch)
	}
	s.chMu.Unlock()

	shell, impl, err := openPty(s, ch, p.str("shell"), p.str("cwd"), env, cols, rows)
	if err != nil {
		return nil, mapError(err)
	}
	sess := &ptySession{ch: ch, owner: owner, impl: impl}
	s.chMu.Lock()
	s.ptys[ch] = sess
	s.chMu.Unlock()
	return map[string]any{"pid": impl.pid(), "shell": shell}, nil
}

func (s *server) dropPty(ch string) {
	s.chMu.Lock()
	delete(s.ptys, ch)
	s.chMu.Unlock()
}

func (p *ptySession) close() { p.impl.close() }

func (s *server) getPty(ch string) (*ptySession, error) {
	s.chMu.Lock()
	sess := s.ptys[ch]
	s.chMu.Unlock()
	if sess == nil {
		return nil, ef("ENOENT", "no pty channel: %s", ch)
	}
	return sess, nil
}

func (s *server) ptyInput(p paramObj) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	sess, err := s.getPty(ch)
	if err != nil {
		return nil, err
	}
	data, err := p.bytes("data")
	if err != nil {
		return nil, err
	}
	if len(data) > maxChunk {
		return nil, ef("ETOOBIG", "input chunk exceeds %d bytes", maxChunk)
	}
	if len(data) > 0 {
		if err := sess.impl.write(data); err != nil {
			return nil, mapError(err)
		}
	}
	return map[string]any{"written": len(data)}, nil
}

func (s *server) ptyResize(p paramObj) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	sess, err := s.getPty(ch)
	if err != nil {
		return nil, err
	}
	cols, ok1 := p.integer("cols")
	rows, ok2 := p.integer("rows")
	if !ok1 || !ok2 || cols <= 0 || rows <= 0 {
		return nil, einval("cols and rows must be positive")
	}
	if err := sess.impl.resize(int(cols), int(rows)); err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"resized": true}, nil
}

func (s *server) ptyClose(p paramObj) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	sess, err := s.getPty(ch)
	if err != nil {
		return nil, err
	}
	sess.close()
	return map[string]any{"closed": true}, nil
}

func (s *server) ptyCwd(p paramObj) (any, error) {
	ch, err := p.reqStr("ch")
	if err != nil {
		return nil, err
	}
	sess, err := s.getPty(ch)
	if err != nil {
		return nil, err
	}
	cwd, err := sess.impl.cwd()
	if err != nil {
		return nil, mapError(err)
	}
	return map[string]any{"cwd": cwd}, nil
}
