package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestWindowsDeviceProcessStopsTreeWhenTaskkillIsDenied(t *testing.T) {
	cfg := settingsTestConfiguration(t)
	node, err := exec.LookPath("node.exe")
	if err != nil {
		t.Fatal(err)
	}
	cfg.node = node
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	binary, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}
	fake := t.TempDir()
	if err := os.WriteFile(filepath.Join(fake, "taskkill.exe"), binary, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", fake+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv(testTaskkillFailureEnv, "1")
	if output, err := exec.Command("taskkill.exe", "/PID", "0", "/T", "/F").CombinedOutput(); err == nil || !strings.Contains(string(output), "拒绝访问") {
		t.Fatalf("没有启用拒绝访问的 taskkill 夹具: %q %v", output, err)
	}
	if err := os.MkdirAll(filepath.Dir(cfg.deviceMain()), 0o700); err != nil {
		t.Fatal(err)
	}
	pidFile := filepath.Join(cfg.home, "fixture-pids.json")
	t.Setenv("CHA_TEST_DEVICE_PIDS", pidFile)
	// 让设备进程再拉起一个长时间运行的子进程，确认关闭 Job 会收掉整棵树。
	const fixture = `
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
setTimeout(() => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });
  child.once('spawn', () => {
    writeFileSync(process.env.CHA_TEST_DEVICE_PIDS, JSON.stringify([process.pid, child.pid]))
    console.log('LITCH_DEVICE_READY')
  })
}, 100)
`
	if err := os.WriteFile(cfg.deviceMain(), []byte(fixture), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ready := make(chan struct{})
	finished := make(chan error, 1)
	device := deviceService{c: cfg}
	go func() {
		_, _, err := device.runOnce(ctx, nil, func() { close(ready) })
		finished <- err
	}()
	select {
	case <-ready:
	case err := <-finished:
		t.Fatalf("设备未就绪: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("等待设备就绪超时")
	}
	data, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	var pids []uint32
	if err := json.Unmarshal(data, &pids); err != nil || len(pids) != 2 {
		t.Fatalf("无效的夹具进程记录: %q %v", data, err)
	}
	handles := make([]windows.Handle, 0, len(pids))
	for _, pid := range pids {
		handle, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE, false, pid)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if state, _ := windows.WaitForSingleObject(handle, 0); state == uint32(windows.WAIT_TIMEOUT) {
				_ = windows.TerminateProcess(handle, 1)
			}
			_ = windows.CloseHandle(handle)
		})
		handles = append(handles, handle)
	}
	cancel()
	select {
	case err := <-finished:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("设备停机收尾失败: %v", err)
		}
	case <-time.After(7 * time.Second):
		t.Fatal("设备进程收尾卡住")
	}
	for i, handle := range handles {
		if state, err := windows.WaitForSingleObject(handle, 1000); err != nil || state != windows.WAIT_OBJECT_0 {
			t.Errorf("进程 %d 没随 Job 退出: %d %v", pids[i], state, err)
		}
	}
}
