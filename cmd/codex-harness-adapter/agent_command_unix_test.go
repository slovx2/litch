//go:build !windows

package main

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAgentEnvironmentKeepsHostGithubSettings(t *testing.T) {
	t.Setenv("GITHUB_TOKEN", "host-fixture")
	t.Setenv("GH_CONFIG_DIR", "/host/fixture")
	t.Setenv("GIT_ALLOW_PROTOCOL", "https:ssh")
	cfg := settingsTestConfiguration(t).forHarness(nativeCodex)
	read := func() map[string]string {
		values := make(map[string]string)
		for _, entry := range cfg.agentEnvironment() {
			key, value, _ := strings.Cut(entry, "=")
			values[key] = value
		}
		return values
	}
	values := read()
	if values["GITHUB_TOKEN"] != "host-fixture" || values["GH_CONFIG_DIR"] != "/host/fixture" ||
		values["GIT_ALLOW_PROTOCOL"] != "https:ssh" || values[githubGuardEnvironment] != "" {
		t.Fatal("共享运行时不应改写宿主 GitHub 凭据或网络设置")
	}
	t.Setenv("BASH_ENV", "$HOME/host-bash-env")
	if read()["BASH_ENV"] != "$HOME/host-bash-env" {
		t.Fatal("用户自己的 Bash 启动脚本应原样保留")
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
		agyAcpShellEnvironment + "=", githubGuardEnvironment + "=",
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
	plain := runCLI(t, "", []string{
		"HOME=" + dir, "PATH=" + slotDir + ":" + host, "LITCH_DEVICE_GITHUB_HARNESS=",
		agyAcpShellEnvironment + "=", githubGuardEnvironment + "=",
	},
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

func TestAgyAcpAgentCommandNeverFallsBackToHostIdentity(t *testing.T) {
	dir := t.TempDir()
	shims := filepath.Join(dir, "shims")
	if err := os.Mkdir(shims, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, tool := range []string{"git", "gh", "lark-cli"} {
		const fake = `#!/bin/sh
if [ "$1" = --list-cmds=builtins ]; then printf 'status\nadd\ncommit\nlog\n'; exit; fi
[ "$GIT_ALLOW_PROTOCOL" = '' ] && [ "$GIT_NO_LAZY_FETCH" = 1 ] && [ -z "$GIT_CONFIG_COUNT" ] || exit 78
printf 'host command\n'
`
		if err := os.WriteFile(filepath.Join(dir, tool), []byte(fake), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	entry := filepath.Join(dir, "unused")
	env := []string{"HOME=" + dir, "PATH=" + shims + ":" + dir, agyAcpShellEnvironment + "=1",
		"GIT_ALLOW_PROTOCOL=https:ssh", "GIT_NO_LAZY_FETCH=0", "GIT_CONFIG_COUNT=1"}
	run := func(args ...string) cliResult {
		return runCLI(t, "", env, append([]string{"agent-command", shims, entry, entry}, args...)...)
	}
	for _, args := range [][]string{{"gh", "--version"}, {"lark-cli", "--version"}, {"git", "fetch"}} {
		got := run(args...)
		if got.code == 0 || got.stdout != "" || !strings.Contains(got.stderr, "litch_agy_external") {
			t.Fatalf("ACP 外部命令未被拦截 %v: %+v", args, got)
		}
	}
	for _, command := range []string{"status", "add", "commit", "log"} {
		if got := run("git", command); got.code != 0 || got.stdout != "host command\n" {
			t.Fatalf("ACP 本地 Git %s 不应被拦截: %+v", command, got)
		}
	}
}

func hostGitBinary() string {
	suffix := filepath.Join("external-agent-gh", "command")
	var directories []string
	for _, item := range filepath.SplitList(os.Getenv("PATH")) {
		clean := filepath.Clean(item)
		if item == "" || clean == suffix || strings.HasSuffix(clean, string(filepath.Separator)+suffix) {
			continue
		}
		directories = append(directories, item)
	}
	return executableOnPath(strings.Join(directories, string(os.PathListSeparator)), []string{"git"})
}

func TestAgyAcpStagesCommitsAndReadsRealGit(t *testing.T) {
	git := hostGitBinary()
	if git == "" {
		t.Skip("未装 Git")
	}
	home := t.TempDir()
	repo, shims := filepath.Join(home, "repo"), filepath.Join(home, "shims")
	if err := os.Mkdir(shims, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"} {
		// 不继承运行单测时的仓库；Git 将空字符串当成无效路径，须真正取消变量。
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	env := []string{
		"HOME=" + home, "XDG_CONFIG_HOME=" + home, "PATH=" + filepath.Dir(git),
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + filepath.Join(home, "gitconfig"),
		"GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=alias.shortcut", "GIT_CONFIG_VALUE_0=!exit 79",
		"GIT_ALLOW_PROTOCOL=https:ssh", "GIT_NO_LAZY_FETCH=0", agyAcpShellEnvironment + "=1", githubGuardEnvironment + "=1",
	}
	entry := filepath.Join(home, "unused")
	base := []string{"agent-command", shims, entry, entry, "git"}
	run := func(args ...string) string {
		t.Helper()
		got := runCLI(t, "", env, append(append([]string{}, base...), args...)...)
		if got.code != 0 {
			t.Fatalf("Git %q 未成功: %+v", args, got)
		}
		return got.stdout
	}
	run("init", repo)
	if err := os.WriteFile(filepath.Join(repo, "notes.txt"), []byte("local fixture\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run("-C", repo, "add", "notes.txt")
	run("-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "local commit")
	if got := run("-C", repo, "log", "-1", "--format=%s"); got != "local commit\n" {
		t.Fatalf("未读到本地提交: %q", got)
	}
	if got := run("-C", repo, "show", "HEAD:notes.txt"); got != "local fixture\n" {
		t.Fatalf("未读到本地树对象: %q", got)
	}
	// 仓库已有的命令别名也不能交给宿主 Git 解析。
	run("-C", repo, "config", "alias.shortcut", "!exit 79")
	got := runCLI(t, "", env, append(base, "-C", repo, "shortcut")...)
	if got.code != 1 || !strings.Contains(got.stderr, "litch_agy_external") {
		t.Fatalf("仓库别名未被拦截: %+v", got)
	}
	// 单独开启 GitHub 守卫时，仍使用此前的凭据分流；不能借 agy 本地规则绕过身份核验。
	guard := append(env, agyAcpShellEnvironment+"=0", githubHarnessEnvironment+"=")
	got = runCLI(t, "", guard, append(base, "-C", repo, "log")...)
	if got.code != 1 || !strings.Contains(got.stderr, "找不到 Litch 会话身份") {
		t.Fatalf("GitHub 守卫改变了已有的拦截: %+v", got)
	}
}

func TestAgyAcpNestedShimsAllowLocalCommitAndBlockRemote(t *testing.T) {
	git := hostGitBinary()
	if git == "" {
		t.Skip("未装 Git")
	}
	home := t.TempDir()
	repo := filepath.Join(home, "repo")
	remote := filepath.Join(home, "remote.git")
	innerShims := filepath.Join(home, "inner-shims")
	outerShims := filepath.Join(home, "outer-shims")
	for _, dir := range []string{innerShims, outerShims} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	entry := filepath.Join(home, "unused")
	outerScript := "#!/bin/sh\nexec '" + strings.ReplaceAll(os.Args[0], "'", "'\\''") + "' agent-command '" +
		strings.ReplaceAll(outerShims, "'", "'\\''") + "' '" + strings.ReplaceAll(entry, "'", "'\\''") + "' '" +
		strings.ReplaceAll(entry, "'", "'\\''") + "' git \"$@\"\n"
	if err := os.WriteFile(filepath.Join(outerShims, "git"), []byte(outerScript), 0o700); err != nil {
		t.Fatal(err)
	}
	env := []string{
		"HOME=" + home, "XDG_CONFIG_HOME=" + home,
		"PATH=" + innerShims + ":" + outerShims + ":" + filepath.Dir(git),
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + filepath.Join(home, "gitconfig"),
		agyAcpShellEnvironment + "=1", githubGuardEnvironment + "=1",
	}
	base := []string{"agent-command", innerShims, entry, entry, "git"}
	run := func(args ...string) cliResult {
		t.Helper()
		return runCLI(t, "", env, append(append([]string{}, base...), args...)...)
	}
	if got := run("init", "-q", repo); got.code != 0 {
		t.Fatalf("嵌套 shim 下 git init 失败: %+v", got)
	}
	if got := run("init", "-q", "--bare", remote); got.code != 0 {
		t.Fatalf("嵌套 shim 下 git init --bare 失败: %+v", got)
	}
	if got := run("-C", repo, "remote", "add", "origin", remote); got.code != 0 {
		t.Fatalf("嵌套 shim 下 git remote add 本地路径失败: %+v", got)
	}
	if err := os.WriteFile(filepath.Join(repo, "note.txt"), []byte("nested\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := run("-C", repo, "add", "note.txt"); got.code != 0 {
		t.Fatalf("嵌套 shim 下 git add 失败: %+v", got)
	}
	if got := run("-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
		"-c", "commit.gpgsign=false", "commit", "-qm", "nested commit"); got.code != 0 {
		t.Fatalf("嵌套 shim 下 git commit 失败: %+v", got)
	}
	if got := run("-C", repo, "show", "HEAD:note.txt"); got.code != 0 || got.stdout != "nested\n" {
		t.Fatalf("嵌套 shim 下 git show 失败: %+v", got)
	}
	if got := run("-C", repo, "push", "origin", "HEAD:refs/heads/fixture"); got.code != 1 || !strings.Contains(got.stderr, "litch_agy_external") {
		t.Fatalf("嵌套 shim 下 git push 未被拦截: %+v", got)
	}
	if got := run("-C", repo, "fetch", "origin"); got.code != 1 || !strings.Contains(got.stderr, "litch_agy_external") {
		t.Fatalf("嵌套 shim 下 git fetch 未被拦截: %+v", got)
	}
}
