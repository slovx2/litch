//go:build !windows

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSelectNewestCLI(t *testing.T) {
	root := t.TempDir()
	first, second := filepath.Join(root, "first", "claude"), filepath.Join(root, "second", "claude")
	official := filepath.Join(root, ".local", "bin", "claude")
	env := []string{"HOME=" + root, "PATH=" + filepath.Dir(first) + ":" + filepath.Dir(second)}
	writeScript(t, first, "echo '2.1.287 (Claude Code)'\n")
	writeScript(t, second, "echo '2.1.300 (Claude Code)'\n")
	writeScript(t, official, "echo '2.1.318 (Claude Code)'\n")
	check := func(configured, want string) {
		t.Helper()
		found, ok := locateCLI("claude-code", configured, env)
		if !ok || found.path != want {
			t.Fatalf("got %+v %v; want %s", found, ok, want)
		}
	}
	check("", official)
	check(first, first)
	check("claude", first)
	passed := withFallbackCLI("claude-code", env)
	if got, _ := envLookup(passed, "CHA_CLAUDE_CLI"); got != official {
		t.Fatal(got)
	}
	// 原地更新后，无需更改设置或重启主进程就能重新探测。
	writeScript(t, first, "echo '2.1.400 (Claude Code)'\n")
	check("", first)
	writeScript(t, second, "echo '2.1.400 (Claude Code)'\n")
	check("", first)
	writeScript(t, first, "echo no-version\n")
	check("", second)
	writeScript(t, second, "echo 9.0.0; exit 1\n")
	writeScript(t, official, "echo no-version\n")
	check("", first)
	if _, ok := locateCLI("claude-code", filepath.Join(root, "missing"), env); ok {
		t.Fatal("不能绕过显式路径")
	}
	// 有的 CLI 把版本写到标准错误，仍然参与同一套排序。
	writeScript(t, second, "echo 2.1.500 >&2\n")
	check("", second)
	// 链到同一文件的多个名字只列一次。
	link := filepath.Join(root, "third", "claude")
	if err := os.MkdirAll(filepath.Dir(link), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(first, link); err != nil {
		t.Fatal(err)
	}
	env[1] += ":" + filepath.Dir(link)
	if got := harnessCLICandidates("claude-code", first, env); len(got) != 3 || !got[0].Selected {
		t.Fatal(got)
	}
}

func TestNewestCLIIncludesNPMGlobal(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	prefix := filepath.Join(root, "global")
	writeScript(t, filepath.Join(bin, "npm"), "echo '"+prefix+"'\n")
	writeScript(t, filepath.Join(bin, "pi"), "echo 1.0.0\n")
	fresh := filepath.Join(prefix, "bin", "pi")
	writeScript(t, fresh, "echo 2.0.0\n")
	env := []string{"HOME=" + root, "PATH=" + bin}
	if found, ok := locateCLI("pi", "", env); !ok || found.path != fresh {
		t.Fatalf("%+v %v", found, ok)
	}
}

func TestInstallScriptWarnsAboutPinnedOldCLI(t *testing.T) {
	rig := newInstallRig(t, "")
	old := filepath.Join(rig.bin, "claude")
	writeScript(t, old, "echo '2.1.287 (Claude Code)'\n")
	rig.configured = old
	writeScript(t, filepath.Join(rig.tools, "curl"), `cat <<'SCRIPT'
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\necho "%s (Claude Code)"\n' "$1" > "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"
SCRIPT
`)
	if err := os.Symlink("/bin/bash", filepath.Join(rig.tools, "bash")); err != nil {
		t.Fatal(err)
	}
	last := rig.finished(t, rig.start(t, "claude-code", installTargetVerified))
	if last.State != installSucceeded || last.Installed == nil || *last.Installed != "2.1.287" || len(rig.found) != 1 || rig.found[0].path != old {
		t.Fatalf("%+v %+v", last, rig.found)
	}
	log := strings.Join(last.Log, "\n")
	if !strings.Contains(log, "2.1.316") || !strings.Contains(log, "修改或清空命令行路径设置") || !strings.Contains(log, old) {
		t.Fatal(log)
	}
}

func TestCachedCLIVersionInPlaceEqualLengthSameModTime(t *testing.T) {
	root := t.TempDir()
	first := filepath.Join(root, "first", "claude")
	official := filepath.Join(root, ".local", "bin", "claude")
	counter := filepath.Join(root, "probes")
	env := []string{"HOME=" + root, "PATH=" + filepath.Dir(first) + ":/bin:/usr/bin"}
	script := func(version string) string {
		return fmt.Sprintf("printf x >> %q\necho '%s (Claude Code)'\n", counter, version)
	}
	writeScript(t, first, script("2.1.287"))
	writeScript(t, official, "echo '2.1.318 (Claude Code)'\n")
	origInfo, err := os.Stat(first)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		found, ok := locateCLI("claude-code", "", env)
		if !ok || found.path != official {
			t.Fatalf("got %+v %v; want %s", found, ok, official)
		}
	}
	if data, err := os.ReadFile(counter); err != nil || len(data) != 1 {
		t.Fatalf("未改动的小脚本应命中缓存，实际探测次数=%d err=%v", len(data), err)
	}
	// 原地等长覆写并固定为完全相同的 mtime，模拟文件系统粗粒度时间戳同 tick 写入。
	writeScript(t, first, script("2.1.400"))
	if err := os.Chtimes(first, origInfo.ModTime(), origInfo.ModTime()); err != nil {
		t.Fatal(err)
	}
	updatedInfo, err := os.Stat(first)
	if err != nil {
		t.Fatal(err)
	}
	if updatedInfo.Size() != origInfo.Size() || !updatedInfo.ModTime().Equal(origInfo.ModTime()) {
		t.Fatalf("夹具未构造出等长同 mtime 条件: orig=(%d,%v) updated=(%d,%v)", origInfo.Size(), origInfo.ModTime(), updatedInfo.Size(), updatedInfo.ModTime())
	}
	found, ok := locateCLI("claude-code", "", env)
	if !ok || found.path != first {
		t.Fatalf("原地等长同 mtime 更新后仍选到旧安装: got %+v %v; want %s", found, ok, first)
	}
	if data, err := os.ReadFile(counter); err != nil || len(data) != 2 {
		t.Fatalf("内容变化后应重探一次，实际探测次数=%d err=%v", len(data), err)
	}
}

func TestCachedCLIVersionAtomicReplaceSameContentAndModTime(t *testing.T) {
	root := t.TempDir()
	wrapper := filepath.Join(root, "bin", "cli")
	versionFile := filepath.Join(root, "bin", "version.txt")
	env := []string{"HOME=" + root, "PATH=/bin:/usr/bin"}
	body := fmt.Sprintf("cat %q\n", versionFile)
	past := time.Now().Add(-time.Minute).Truncate(time.Second)
	writeScript(t, wrapper, body)
	if err := os.WriteFile(versionFile, []byte("1.0.0\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(wrapper, past, past); err != nil {
		t.Fatal(err)
	}
	if got := cachedCLIVersion(context.Background(), wrapper, env); got != "1.0.0" {
		t.Fatalf("got %q; want 1.0.0", got)
	}
	// 用新文件原子替换，保持路径、长度、内容与 mtime 完全一致（模拟包升级后保留固定 mtime 的包装入口）。
	if err := os.WriteFile(versionFile, []byte("2.0.0\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	replacement := wrapper + ".next"
	writeScript(t, replacement, body)
	if err := os.Chtimes(replacement, past, past); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, wrapper); err != nil {
		t.Fatal(err)
	}
	if got := cachedCLIVersion(context.Background(), wrapper, env); got != "2.0.0" {
		t.Fatalf("新 inode 替换后应重新探测: got %q; want 2.0.0", got)
	}
}

func TestCachedCLIVersionLargeFileRacyModTimeGuard(t *testing.T) {
	root := t.TempDir()
	scriptPath := filepath.Join(root, "bin", "large-cli")
	counter := filepath.Join(root, "probes")
	env := []string{"HOME=" + root, "PATH=/bin:/usr/bin"}
	padding := "#" + strings.Repeat("a", cliVersionDigestLimit+1024) + "\n"
	largeScript := func(version string) string {
		return fmt.Sprintf("%sprintf x >> %q\necho '%s'\n", padding, counter, version)
	}
	writeScript(t, scriptPath, largeScript("2.1.287"))
	origInfo, err := os.Stat(scriptPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := cachedCLIVersion(context.Background(), scriptPath, env); got != "2.1.287" {
		t.Fatalf("got %q; want 2.1.287", got)
	}
	// 刚写入的大文件在粗粒度时间窗口内原地等长覆写，不应被 (size, mtime) 缓存卡死。
	writeScript(t, scriptPath, largeScript("2.1.400"))
	if err := os.Chtimes(scriptPath, origInfo.ModTime(), origInfo.ModTime()); err != nil {
		t.Fatal(err)
	}
	if got := cachedCLIVersion(context.Background(), scriptPath, env); got != "2.1.400" {
		t.Fatalf("大文件时间窗口内更新后应重新探测: got %q; want 2.1.400", got)
	}
	// mtime 离开时间窗口后，大文件恢复缓存且无需全量读取。
	past := time.Now().Add(-time.Minute).Truncate(time.Second)
	if err := os.Chtimes(scriptPath, past, past); err != nil {
		t.Fatal(err)
	}
	if got := cachedCLIVersion(context.Background(), scriptPath, env); got != "2.1.400" {
		t.Fatalf("got %q; want 2.1.400", got)
	}
	afterFirst, err := os.ReadFile(counter)
	if err != nil {
		t.Fatal(err)
	}
	if got := cachedCLIVersion(context.Background(), scriptPath, env); got != "2.1.400" {
		t.Fatalf("got %q; want 2.1.400", got)
	}
	afterSecond, err := os.ReadFile(counter)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterSecond) != len(afterFirst) {
		t.Fatalf("稳定大文件应命中缓存: first=%d second=%d", len(afterFirst), len(afterSecond))
	}
}
