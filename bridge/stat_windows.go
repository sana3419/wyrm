//go:build windows

package main

import "os"

// Windows has no POSIX hardlink count in os.FileInfo; report 1.
func nlinkOf(fi os.FileInfo) uint64 { return 1 }
