// 由设备进程在与 Windows 助手相同的用户会话中启动。只读状态，不切换桌面、不发输入。
package main

import (
	"fmt"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func main() { fmt.Println(desktopStatus()) }

func desktopStatus() string {
	wts := windows.NewLazySystemDLL("wtsapi32.dll")
	var data *byte
	var size uint32
	// WTSINFOEXW 的 Level 1 联合体按 8 字节对齐。仅使用开头三个 DWORD。
	type infoEx struct {
		level                 uint32
		_                     uint32
		session, state, flags uint32
	}
	ok, _, _ := wts.NewProc("WTSQuerySessionInformationW").Call(
		0, 0xffffffff, 25, // WTS_CURRENT_SERVER_HANDLE、WTS_CURRENT_SESSION、WTSSessionInfoEx
		uintptr(unsafe.Pointer(&data)), uintptr(unsafe.Pointer(&size)))
	if ok == 0 || data == nil {
		return "unknown"
	}
	defer wts.NewProc("WTSFreeMemory").Call(uintptr(unsafe.Pointer(data)))
	if uintptr(size) < unsafe.Sizeof(infoEx{}) {
		return "unknown"
	}
	info := (*infoEx)(unsafe.Pointer(data))
	if info.level != 1 || info.session == 0 {
		return "unknown"
	}
	if info.flags == 0 { // WTS_SESSIONSTATE_LOCK；不把 UAC 或拒绝访问猜成锁屏
		return "locked"
	}
	if info.state != 0 || info.flags != 1 { // WTSActive、WTS_SESSIONSTATE_UNLOCK
		return "unavailable"
	}
	user := windows.NewLazySystemDLL("user32.dll")
	desktop, _, _ := user.NewProc("OpenInputDesktop").Call(0, 0, 1) // DESKTOP_READOBJECTS
	if desktop == 0 {
		return "unavailable"
	}
	defer user.NewProc("CloseDesktop").Call(desktop)
	var name [256]uint16
	ok, _, _ = user.NewProc("GetUserObjectInformationW").Call(
		desktop, 2, uintptr(unsafe.Pointer(&name[0])), unsafe.Sizeof(name), uintptr(unsafe.Pointer(&size))) // UOI_NAME
	if ok == 0 {
		return "unknown"
	}
	if !strings.EqualFold(windows.UTF16ToString(name[:]), "Default") {
		return "unavailable"
	}
	return "interactive"
}
