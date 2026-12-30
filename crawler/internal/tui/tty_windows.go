//go:build windows

package tui

import (
	"os"
	"syscall"
	"unsafe"
)

const enableVirtualTerminalProcessing = 0x0004

var (
	kernel32                       = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleMode             = kernel32.NewProc("GetConsoleMode")
	procSetConsoleMode             = kernel32.NewProc("SetConsoleMode")
	procGetConsoleScreenBufferInfo = kernel32.NewProc("GetConsoleScreenBufferInfo")
)

type coord struct {
	x, y int16
}

type smallRect struct {
	left, top, right, bottom int16
}

type consoleScreenBufferInfo struct {
	size              coord
	cursorPosition    coord
	attributes        uint16
	window            smallRect
	maximumWindowSize coord
}

func enableTTY(f *os.File) (bool, int, func()) {
	if f == nil {
		return false, 0, func() {}
	}
	handle := f.Fd()
	var mode uint32
	r1, _, _ := procGetConsoleMode.Call(handle, uintptr(unsafe.Pointer(&mode)))
	if r1 == 0 {
		return false, 0, func() {}
	}

	restore := func() {}
	if mode&enableVirtualTerminalProcessing == 0 {
		newMode := mode | enableVirtualTerminalProcessing
		if r2, _, _ := procSetConsoleMode.Call(handle, uintptr(newMode)); r2 != 0 {
			restore = func() {
				_, _, _ = procSetConsoleMode.Call(handle, uintptr(mode))
			}
		}
	}

	return true, consoleWidth(handle), restore
}

func consoleWidth(handle uintptr) int {
	var info consoleScreenBufferInfo
	if r, _, _ := procGetConsoleScreenBufferInfo.Call(handle, uintptr(unsafe.Pointer(&info))); r != 0 {
		if w := int(info.window.right-info.window.left) + 1; w > 20 {
			return w
		}
	}
	return defaultTermWidth
}

func currentWidth(f *os.File) int {
	if f == nil {
		return defaultTermWidth
	}
	return consoleWidth(f.Fd())
}
