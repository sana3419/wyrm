//go:build !linux && !darwin && !windows

package main

func openPty(s *server, ch, shell, cwd string, env []string, cols, rows int) (string, ptyImpl, error) {
	return "", nil, ef("EUNSUPPORTED", "pty not supported on this platform")
}
