//go:build !windows

package main

import (
	"bytes"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/slovx2/litch/internal/hostplatform"
)

// 停运行时：收到 SIGTERM 自己退出的不强杀；不理 SIGTERM 的等满宽限才强杀，并在日志里记一行。
func TestStopRuntimeProcessWaitsForGraceBeforeKilling(t *testing.T) {
	start := func(script string) (*exec.Cmd, chan struct{}) {
		t.Helper()
		process := exec.Command("/bin/sh", "-c", script)
		hostplatform.Prepare(process)
		if err := process.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		go func() { _ = process.Wait(); close(done) }()
		// 等 shell 装好 trap
		time.Sleep(100 * time.Millisecond)
		return process, done
	}

	polite, done := start("trap 'exit 0' TERM; while :; do sleep 0.05; done")
	var log bytes.Buffer
	if err := stopRuntimeProcess(polite, done, func() {}, true, 5*time.Second, &log); err != nil {
		t.Fatalf("优雅停机失败: %v", err)
	}
	if log.Len() != 0 {
		t.Fatalf("没强杀不该记日志：%q", log.String())
	}

	stubborn, done := start("trap '' TERM; while :; do sleep 0.05; done")
	began := time.Now()
	if err := stopRuntimeProcess(stubborn, done, func() {}, true, 300*time.Millisecond, &log); err != nil {
		t.Fatalf("不理 SIGTERM 的进程应在宽限后被强杀: %v", err)
	}
	if waited := time.Since(began); waited < 300*time.Millisecond {
		t.Fatalf("宽限没等满就强杀：%s", waited)
	}
	if !strings.Contains(log.String(), "300ms") {
		t.Fatalf("强杀要在运行时日志里记一行：%q", log.String())
	}
}
