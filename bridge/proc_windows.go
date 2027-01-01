//go:build windows

package main

import (
	"os/exec"
	"strconv"
)

func shellCommand(cmdStr string) *exec.Cmd {
	return exec.Command("cmd", "/C", cmdStr)
}

func applyProcAttr(cmd *exec.Cmd) {
	// ConPTY handles its own process attributes; plain exec uses defaults.
}

// killProcessGroup uses taskkill /T /F to tear down the process tree.
func killProcessGroup(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	pid := strconv.Itoa(cmd.Process.Pid)
	tk := exec.Command("taskkill", "/T", "/F", "/PID", pid)
	if err := tk.Run(); err != nil {
		_ = cmd.Process.Kill()
	}
}

func exitSignal(ee *exec.ExitError) string { return "" }
