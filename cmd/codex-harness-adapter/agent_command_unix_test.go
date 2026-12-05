//go:build !windows

package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGithubGuardSurvivesLoginShellPathReset(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("需要 Bash 运行隔离登录 shell")
	}
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("需要 Git 验证远程传输")
	}
	dir := t.TempDir()
	host, shims := filepath.Join(dir, "host"), filepath.Join(dir, "shims")
	config := filepath.Join(dir, ".config", "gh")
	for _, path := range []string{host, shims, config} {
		if err := os.MkdirAll(path, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(git, filepath.Join(host, "git")); err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(dir, "profile")
	files := map[string]string{
		filepath.Join(host, "gh"): "#!/bin/sh\nif [ -n \"$GH_TOKEN\" ]; then echo env-personal; exit; fi\n" +
			"if [ -f \"${GH_CONFIG_DIR:-$HOME/.config/gh}/hosts.yml\" ]; then echo personal; exit; fi\n" +
			"echo github-identity-required >&2\nexit 1\n",
		filepath.Join(shims, "github-identity-required"): "Use the managed session.\n",
		filepath.Join(config, "hosts.yml"):               "github.com:\n    user: personal\n",
		profile:                                          "export PATH=\"$HOST_FIXTURE:/usr/bin:/bin\"\n",
	}
	for file, body := range files {
		if err := os.WriteFile(file, []byte(body), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	env := []string{"HOME=" + dir, "PATH=" + shims + ":" + host, "HOST_FIXTURE=" + host,
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_TERMINAL_PROMPT=0", "LC_ALL=C"}
	run := func(environment []string, script string) (string, error) {
		// 用隔离 profile 模拟 /etc/profile 的绝对 PATH，真实系统和用户的启动文件都不读。
		proc := exec.Command(bash, "--noprofile", "-lc", ". \"$1\"; "+script, "fixture", profile)
		proc.Env, proc.Dir = environment, dir
		got, err := proc.CombinedOutput()
		return string(got), err
	}
	if got, err := run(env, "gh pr comment 828"); err != nil || got != "personal\n" {
		t.Fatalf("旧环境未复现宿主身份: %q %v", got, err)
	}
	guard := guardAgentGithubEnvironment(append(env, "GH_TOKEN=personal-fixture"), shims)
	if got, err := run(guard, "gh pr comment 828"); err == nil || !strings.Contains(got, "github-identity-required") {
		t.Fatalf("PATH 重设后系统 gh 仍可用个人身份: %q %v", got, err)
	}
	var received atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		received.Add(1)
		http.Error(w, "fixture stops before write", http.StatusForbidden)
	}))
	t.Cleanup(server.Close)
	for _, args := range [][]string{{"init"}, {"-c", "user.name=Fixture", "-c", "user.email=f@example.invalid", "commit", "--allow-empty", "-m", "root"}} {
		proc := exec.Command(git, args...)
		proc.Env, proc.Dir = env, dir
		if out, err := proc.CombinedOutput(); err != nil {
			t.Fatalf("Git 夹具初始化: %s %v", out, err)
		}
	}
	push := "git -c http.sslVerify=false push " + server.URL + "/demo.git HEAD:refs/heads/main"
	_, _ = run(env, push)
	if received.Load() == 0 {
		t.Fatal("对照组未连接回环 Git")
	}
	received.Store(0)
	if got, err := run(guard, push); err == nil || !strings.Contains(got, "transport 'https' not allowed") || received.Load() != 0 {
		t.Fatalf("PATH 重设后的 Git 未在传输前拦下: %q %v", got, err)
	}
}

func TestAgentCommandUsesHostGitBeforeStartingNode(t *testing.T) {
	dir := t.TempDir()
	host := filepath.Join(dir, "host")
	slotDir := filepath.Join(dir, "shims")
	for _, path := range []string{host, slotDir} {
		if err := os.Mkdir(path, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	node := filepath.Join(dir, "node")
	alias := filepath.Join(dir, "another-path-to-shims")
	if err := os.Symlink(slotDir, alias); err != nil {
		t.Fatal(err)
	}
	for path, contents := range map[string]string{
		node:                            "#!/bin/sh\nprintf 'node started\\n'\n",
		filepath.Join(host, "git"):      "#!/bin/sh\nprintf 'git:%s\\n' \"$@\"\nexit 42\n",
		filepath.Join(host, "gh"):       "#!/bin/sh\nprintf 'host gh\\n'\n",
		filepath.Join(host, "lark-cli"): "#!/bin/sh\nprintf 'host lark\\n'\n",
		filepath.Join(slotDir, "git"):   "#!/bin/sh\nexit 99\n",
	} {
		if err := os.WriteFile(path, []byte(contents), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	env := []string{
		"HOME=" + dir, "PATH=" + slotDir + ":" + alias + ":" + host, "PI_SESSION_ID=test",
		"LITCH_DEVICE_GITHUB_HARNESS=pi", "LITCH_DEVICE_SOCKET=" + filepath.Join(dir, "device.sock"),
	}
	run := func(mode string, argv ...string) cliResult {
		return runCLI(t, "", env, append([]string{"agent-command", slotDir, node, node, mode}, argv...)...)
	}
	var held []*os.File
	for range agentCommandSlots {
		slot, err := acquireAgentCommandSlot(slotDir)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = slot.Close() })
		held = append(held, slot)
	}
	got := run("git", "-c", "protocol.file.allow=user", "-c", "log.showSignature=false",
		"-C", "directory with spaces", "rev-parse", "--is-inside-work-tree")
	if got.code != 42 || !strings.Contains(got.stdout, "git:directory with spaces\ngit:rev-parse\ngit:--is-inside-work-tree\n") {
		t.Fatalf("普通 Git 命令未直达宿主: %+v", got)
	}
	if got := run("git", "fetch"); got.code != 75 || got.stdout != "" {
		t.Fatalf("并发满时仍启动了凭据入口: %+v", got)
	}
	if got := run("git", "remote", "-v", "update"); got.code != 75 {
		t.Fatalf("可联网的 Git remote 子命令绕过了凭据入口: %+v", got)
	}
	// 有 GitHub 上下文时 gh --version 也要问设备，不能直接报宿主 gh 的版本。
	if got := run("gh", "--version"); got.code != 75 || got.stdout != "" {
		t.Fatalf("gh --version 绕过了凭据入口: %+v", got)
	}
	// lark-cli 同样要问设备（经理绑了飞书应用时用设备的代理），没有会话上下文的直达宿主。
	if got := run("lark-cli", "--version"); got.code != 75 || got.stdout != "" {
		t.Fatalf("lark-cli 绕过了设备入口: %+v", got)
	}
	plain := runCLI(t, "", []string{"HOME=" + dir, "PATH=" + slotDir + ":" + host, "LITCH_DEVICE_GITHUB_HARNESS="},
		"agent-command", slotDir, node, node, "lark-cli", "--version")
	if plain.code != 0 || plain.stdout != "host lark\n" {
		t.Fatalf("没有会话上下文的 lark-cli 未直达宿主: %+v", plain)
	}
	_ = held[0].Close()
	if got := run("git", "fetch"); got.code != 0 || got.stdout != "node started\n" {
		t.Fatalf("归还席位后未恢复凭据入口: %+v", got)
	}
}

func TestRuntimeProbeDoesNotStartWhenSlotsFull(t *testing.T) {
	for range runtimeProbeConcurrency {
		runtimeProbeSlots <- struct{}{}
	}
	defer func() {
		for range runtimeProbeConcurrency {
			<-runtimeProbeSlots
		}
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 80*time.Millisecond)
	defer cancel()
	marker := filepath.Join(t.TempDir(), "started")
	command := exec.CommandContext(ctx, "/bin/sh", "-c", `echo began > "$1"`, "sh", marker)
	if err := runRuntimeProbe(ctx, command); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("等待席位没有按总时限结束: %v", err)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("已满时启动了子进程: %v", err)
	}
}

func TestRuntimeProbeKillsChildProcessGroup(t *testing.T) {
	started := filepath.Join(t.TempDir(), "started")
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer read.Close()
	defer write.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	command := exec.CommandContext(ctx, "/bin/sh", "-c",
		`(trap '' TERM; touch "$1"; exec sleep 30) & wait`, "sh", started)
	command.Stdout = write
	done := make(chan error, 1)
	go func() { done <- runRuntimeProbe(ctx, command) }()
	until := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(started); err == nil {
			break
		}
		if time.Now().After(until) {
			t.Fatal("探测子进程未启动")
		}
		time.Sleep(10 * time.Millisecond)
	}
	// 用管道观察孙进程持有的文件描述符；整个进程组退出，管道才能立即关闭。
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("取消没有终止探测")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("探测子进程没有按时终止")
	}
	_ = write.Close()
	if err := read.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := read.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("子进程还持有输出管道: %v", err)
	}
}
