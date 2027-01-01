//go:build windows

package main

import (
	"context"
	"sync"

	"github.com/UserExistsError/conpty"
)

type ptyWin struct {
	srv       *server
	ch        string
	cpty      *conpty.ConPty
	ctx       context.Context
	cancel    context.CancelFunc
	mu        sync.Mutex
	closed    bool
	closeOnce sync.Once
	done      chan struct{}
}

func openPty(s *server, ch, shell, cwd string, env []string, cols, rows int) (string, ptyImpl, error) {
	if shell == "" {
		shell = "powershell.exe"
	}
	opts := []conpty.ConPtyOption{conpty.ConPtyDimensions(cols, rows)}
	if cwd != "" {
		opts = append(opts, conpty.ConPtyWorkDir(cwd))
	}
	if len(env) > 0 {
		opts = append(opts, conpty.ConPtyEnv(env))
	}
	cpty, err := conpty.Start(shell, opts...)
	if err != nil {
		return "", nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	p := &ptyWin{srv: s, ch: ch, cpty: cpty, ctx: ctx, cancel: cancel, done: make(chan struct{})}
	go p.pump()
	go p.wait()
	return shell, p, nil
}

func (p *ptyWin) pid() int { return p.cpty.Pid() }

func (p *ptyWin) pump() {
	buf := make([]byte, 32<<10)
	for {
		n, err := p.cpty.Read(buf)
		if n > 0 {
			p.srv.emit("pty.data", p.ch, map[string]any{"data": encodeB64(buf[:n])})
		}
		if err != nil {
			return
		}
	}
}

func (p *ptyWin) wait() {
	code, err := p.cpty.Wait(p.ctx)
	exit := int(code)
	if err != nil {
		exit = -1
	}
	p.srv.emit("pty.exit", p.ch, map[string]any{"code": exit})
	p.srv.dropPty(p.ch)
	close(p.done)
}

func (p *ptyWin) write(data []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return ef("ENOENT", "pty closed")
	}
	_, err := p.cpty.Write(data)
	return err
}

func (p *ptyWin) resize(cols, rows int) error {
	return p.cpty.Resize(cols, rows)
}

func (p *ptyWin) cwd() (string, error) { return "", nil }

func (p *ptyWin) close() {
	p.closeOnce.Do(func() {
		p.mu.Lock()
		p.closed = true
		p.mu.Unlock()
		p.cancel()
		_ = p.cpty.Close()
	})
}
