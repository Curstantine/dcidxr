//go:build !windows

package tui

import (
	"os"
	"strconv"
)

func enableTTY(f *os.File) (bool, int, func()) {
	if f == nil {
		return false, 0, func() {}
	}
	fi, err := f.Stat()
	if err != nil || fi.Mode()&os.ModeCharDevice == 0 {
		return false, 0, func() {}
	}
	return true, currentWidth(f), func() {}
}

func currentWidth(_ *os.File) int {
	if raw := os.Getenv("COLUMNS"); raw != "" {
		if w, err := strconv.Atoi(raw); err == nil && w > 20 {
			return w
		}
	}
	return defaultTermWidth
}
