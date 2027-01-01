// Package main implements wyrm-bridge: the Wyrm remote resource agent.
// Protocol: NDJSON over stdin/stdout, see ARCHITECTURE-ENVIRONMENTS.md §4.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var version = "dev"

const (
	maxFrame    = 2 << 20   // 2MiB per NDJSON frame
	maxChunk    = 256 << 10 // 256KiB per raw binary chunk
	idleTimeout = 300 * time.Second
)

// ---------- protocol types ----------

type request struct {
	ID     any             `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Owner  string          `json:"owner"`
}

type respOK struct {
	ID     any  `json:"id"`
	OK     bool `json:"ok"`
	Result any  `json:"result"`
}

type errInfo struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type respErr struct {
	ID    any     `json:"id"`
	OK    bool    `json:"ok"`
	Error errInfo `json:"error"`
}

type event struct {
	Ev   string `json:"ev"`
	Ch   string `json:"ch"`
	Data any    `json:"data"`
}

type berr struct {
	code string
	msg  string
}

func (e *berr) Error() string { return e.code + ": " + e.msg }

func ef(code, format string, a ...any) *berr {
	return &berr{code, fmt.Sprintf(format, a...)}
}

func einval(format string, a ...any) *berr { return ef("EINVAL", format, a...) }

// mapError translates os errors (and our own berr) to protocol error codes.
func mapError(err error) *berr {
	var be *berr
	if errors.As(err, &be) {
		return be
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return ef("ENOENT", "%v", err)
	case errors.Is(err, os.ErrPermission):
		return ef("EACCES", "%v", err)
	case errors.Is(err, os.ErrExist):
		return ef("EEXIST", "%v", err)
	case errors.Is(err, os.ErrInvalid):
		return ef("EINVAL", "%v", err)
	case errors.Is(err, context.Canceled):
		return ef("ECANCELLED", "%v", err)
	default:
		return ef("EINTERNAL", "%v", err)
	}
}

// ---------- server ----------

type server struct {
	out          *json.Encoder
	writeMu      sync.Mutex
	chMu         sync.Mutex
	execs        map[string]*execChan
	ptys         map[string]*ptySession
	xfer         map[string]context.CancelFunc // in-flight fs transfers by owner
	owners       map[string]struct{}
	lastActivity atomic.Int64
	shutdown     chan struct{}
	shutdownOnce sync.Once
}

func newServer(w io.Writer) *server {
	s := &server{
		out:      json.NewEncoder(w),
		execs:    map[string]*execChan{},
		ptys:     map[string]*ptySession{},
		xfer:     map[string]context.CancelFunc{},
		owners:   map[string]struct{}{},
		shutdown: make(chan struct{}),
	}
	s.out.SetEscapeHTML(false)
	s.touch()
	return s
}

func (s *server) touch() { s.lastActivity.Store(time.Now().UnixNano()) }

func (s *server) send(v any) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	// One frame per lock hold: a slow reader must not stall other channels
	// longer than a single frame write.
	_ = s.out.Encode(v)
}

func (s *server) reply(id any, result any) {
	s.send(respOK{ID: id, OK: true, Result: result})
}

func (s *server) replyErr(id any, err error) {
	be := mapError(err)
	s.send(respErr{ID: id, OK: false, Error: errInfo{Code: be.code, Message: be.msg}})
}

func (s *server) emit(ev, ch string, data any) {
	s.send(event{Ev: ev, Ch: ch, Data: data})
}

func (s *server) triggerShutdown() {
	s.shutdownOnce.Do(func() { close(s.shutdown) })
}

func (s *server) trackOwner(owner string) {
	if owner == "" {
		return
	}
	s.chMu.Lock()
	s.owners[owner] = struct{}{}
	s.chMu.Unlock()
}

func (s *server) activeChannels() int {
	s.chMu.Lock()
	defer s.chMu.Unlock()
	return len(s.execs) + len(s.ptys)
}

// cleanupAll kills every exec channel and pty session; used on stdin EOF,
// idle timeout and shutdown.
func (s *server) cleanupAll() {
	s.chMu.Lock()
	execs := make([]*execChan, 0, len(s.execs))
	for _, e := range s.execs {
		execs = append(execs, e)
	}
	ptys := make([]*ptySession, 0, len(s.ptys))
	for _, p := range s.ptys {
		ptys = append(ptys, p)
	}
	for _, cancel := range s.xfer {
		cancel()
	}
	s.chMu.Unlock()
	for _, e := range execs {
		e.kill()
	}
	for _, p := range ptys {
		p.close()
	}
}

// cancelChannel cancels one channel: kill exec process group / close pty.
// Returns false when the channel does not exist.
func (s *server) cancelChannel(ch string) bool {
	s.chMu.Lock()
	e := s.execs[ch]
	p := s.ptys[ch]
	s.chMu.Unlock()
	if e != nil {
		e.kill()
		return true
	}
	if p != nil {
		p.close()
		return true
	}
	return false
}

// cancelOwner only affects channels belonging to owner (plus its in-flight
// fs transfers); other owners' channels are untouched.
func (s *server) cancelOwner(owner string) int {
	s.chMu.Lock()
	var execs []*execChan
	var ptys []*ptySession
	for ch, e := range s.execs {
		if e.owner == owner {
			execs = append(execs, e)
			delete(s.execs, ch) // drop now so cleanup doesn't double-kill
		}
	}
	for ch, p := range s.ptys {
		if p.owner == owner {
			ptys = append(ptys, p)
			delete(s.ptys, ch)
		}
	}
	for o, cancel := range s.xfer {
		if o == owner {
			cancel()
			delete(s.xfer, o)
		}
	}
	s.chMu.Unlock()
	for _, e := range execs {
		e.cancel()
	}
	for _, p := range ptys {
		p.close()
	}
	return len(execs) + len(ptys)
}

// registerXfer tracks an in-flight fs transfer for cancelOwner.
func (s *server) registerXfer(owner string) (context.Context, func()) {
	ctx, cancel := context.WithCancel(context.Background())
	if owner != "" {
		s.chMu.Lock()
		// One owner may run several requests; chain cancels under a key list.
		key := owner + "\x00" + fmt.Sprint(time.Now().UnixNano())
		s.xfer[key] = cancel
		s.chMu.Unlock()
		return ctx, func() {
			cancel()
			s.chMu.Lock()
			delete(s.xfer, key)
			s.chMu.Unlock()
		}
	}
	return ctx, cancel
}

// ---------- dispatch ----------

func (s *server) handle(req *request) {
	defer func() {
		if r := recover(); r != nil {
			s.replyErr(req.ID, ef("EINTERNAL", "panic: %v", r))
		}
	}()
	p := params(req.Params)
	owner := req.Owner
	if owner == "" {
		owner = p.str("owner")
	}
	s.trackOwner(owner)
	var result any
	var err error
	switch req.Method {
	case "hello":
		result, err = s.hello()
	case "ping":
		result = map[string]any{"pong": true}
	case "shutdown":
		result = map[string]any{"bye": true}
	case "cancel":
		ch := p.str("ch")
		if ch == "" {
			err = einval("cancel requires ch")
			break
		}
		ok := s.cancelChannel(ch)
		// Interrupt an in-flight fs transfer tagged with this ch, if any.
		s.chMu.Lock()
		if cancel, found := s.xfer[ch]; found {
			cancel()
		}
		s.chMu.Unlock()
		result = map[string]any{"cancelled": ok}
	case "cancelOwner":
		o := p.str("owner")
		if o == "" {
			err = einval("cancelOwner requires owner")
			break
		}
		n := s.cancelOwner(o)
		result = map[string]any{"cancelled": n}
	case "exec.run":
		result, err = s.execRun(p, owner)
	case "exec.stdin":
		result, err = s.execStdin(p)
	case "exec.kill":
		result, err = s.execKill(p)
	case "exec.list":
		result = s.execList()
	case "fs.stat":
		result, err = fsStat(p)
	case "fs.chmod":
		result, err = fsChmod(p)
	case "fs.read":
		result, err = s.fsRead(p, owner)
	case "fs.write":
		result, err = s.fsWrite(p, owner)
	case "fs.list":
		result, err = fsList(p)
	case "fs.mkdir":
		result, err = fsMkdir(p)
	case "fs.remove":
		result, err = fsRemove(p)
	case "fs.rename":
		result, err = fsRename(p)
	case "fs.copy":
		result, err = fsCopy(p)
	case "fs.realpath":
		result, err = fsRealpath(p)
	case "fs.hash":
		result, err = s.fsHash(p, owner)
	case "fs.search":
		result, err = fsSearch(p)
	case "fs.grep":
		result, err = fsGrep(p)
	case "pty.open":
		result, err = s.ptyOpen(p, owner)
	case "pty.input":
		result, err = s.ptyInput(p)
	case "pty.resize":
		result, err = s.ptyResize(p)
	case "pty.close":
		result, err = s.ptyClose(p)
	case "pty.cwd":
		result, err = s.ptyCwd(p)
	case "info.system":
		result, err = s.infoSystem()
	default:
		err = ef("EUNSUPPORTED", "unknown method: %s", req.Method)
	}
	if err != nil {
		s.replyErr(req.ID, err)
		return
	}
	if result == nil {
		result = map[string]any{}
	}
	s.reply(req.ID, result)
	if req.Method == "shutdown" {
		s.triggerShutdown()
	}
}

func (s *server) hello() (any, error) {
	sys := sysInfo()
	sys["protocol"] = 1
	sys["version"] = version
	sys["pid"] = os.Getpid()
	return sys, nil
}

func (s *server) infoSystem() (any, error) {
	sys := sysInfo()
	sys["pathSep"] = string(os.PathSeparator)
	sys["tmpdir"] = os.TempDir()
	return sys, nil
}

func sysInfo() map[string]any {
	home, _ := os.UserHomeDir()
	host, _ := os.Hostname()
	user := os.Getenv("USER")
	if user == "" {
		user = os.Getenv("USERNAME")
	}
	shell := os.Getenv("SHELL")
	if runtime.GOOS == "windows" && shell == "" {
		shell = os.Getenv("ComSpec")
	}
	return map[string]any{
		"os":           runtime.GOOS,
		"arch":         runtime.GOARCH,
		"home":         home,
		"user":         user,
		"shell":        shell,
		"hostname":     host,
		"capabilities": []string{"exec", "fs", "pty", "search"},
	}
}

// ---------- params helper ----------

type paramObj map[string]any

func params(raw json.RawMessage) paramObj {
	if len(raw) == 0 {
		return paramObj{}
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return paramObj{}
	}
	return m
}

func (p paramObj) str(key string) string {
	v, _ := p[key].(string)
	return v
}

func (p paramObj) boolean(key string) bool {
	v, _ := p[key].(bool)
	return v
}

func (p paramObj) num(key string) (float64, bool) {
	v, ok := p[key].(float64)
	return v, ok
}

func (p paramObj) integer(key string) (int64, bool) {
	v, ok := p.num(key)
	return int64(v), ok
}

func (p paramObj) reqStr(key string) (string, error) {
	v := p.str(key)
	if v == "" {
		return "", einval("missing parameter: %s", key)
	}
	return v, nil
}

func (p paramObj) bytes(key string) ([]byte, error) {
	v := p.str(key)
	if v == "" {
		return nil, nil
	}
	b, err := decodeB64(v)
	if err != nil {
		return nil, einval("invalid base64 in %s: %v", key, err)
	}
	return b, nil
}

// ---------- run loop ----------

func (s *server) run(r io.Reader) {
	var wg sync.WaitGroup
	lines := make(chan []byte, 64)
	readErr := make(chan error, 1)
	go func() {
		br := bufio.NewReaderSize(r, 64<<10)
		for {
			line, err := readFrame(br, maxFrame)
			if err != nil {
				if errors.Is(err, errTooBig) {
					s.replyErr(nil, ef("ETOOBIG", "frame exceeds %d bytes", maxFrame))
					continue
				}
				readErr <- err
				close(lines)
				return
			}
			lines <- line
		}
	}()

	idleTicker := time.NewTicker(5 * time.Second)
	defer idleTicker.Stop()
	readerDone := false

loop:
	for {
		select {
		case line, ok := <-lines:
			if !ok {
				readerDone = true
				break loop
			}
			s.touch()
			line = trimFrame(line)
			if len(strings.TrimSpace(string(line))) == 0 {
				continue
			}
			var req request
			if err := json.Unmarshal(line, &req); err != nil {
				s.replyErr(nil, einval("invalid JSON frame: %v", err))
				continue
			}
			wg.Add(1)
			go func(req request) {
				defer wg.Done()
				s.handle(&req)
			}(req)
		case <-idleTicker.C:
			last := time.Unix(0, s.lastActivity.Load())
			if s.activeChannels() == 0 && time.Since(last) > idleTimeout {
				break loop
			}
		case <-s.shutdown:
			break loop
		}
	}
	s.cleanupAll()
	// Give in-flight handlers a moment to flush their replies; events after
	// exit are dropped by the host anyway.
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
	}
	_ = readerDone
}

func main() {
	args := os.Args[1:]
	if len(args) > 0 && args[0] == "--version" {
		fmt.Println(version)
		return
	}
	if len(args) == 0 || args[0] != "--stdio" {
		fmt.Fprintln(os.Stderr, "usage: wyrm-bridge --stdio | --version")
		os.Exit(2)
	}
	s := newServer(os.Stdout)
	s.run(os.Stdin)
}
