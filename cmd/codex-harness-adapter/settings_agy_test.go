package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestAgyDisableAutoUpdate(t *testing.T) {
	cfg := settingsTestConfiguration(t)
	t.Setenv("HOME", cfg.home)
	t.Setenv("USERPROFILE", cfg.home)
	t.Setenv(agyDisableAutoUpdateVariable, "")
	schema := buildSettingsSchema(cfg)
	spec, found := schema.spec(agyDisableAutoUpdateKey)
	if !found || spec.Type != settingBoolean || spec.Default != false ||
		spec.Scope != harnessScope("agy") || spec.Restart != restartHarness {
		t.Fatalf("声明不对: %+v", spec)
	}
	write := func(version int, enabled bool) {
		t.Helper()
		_, problem, err := cfg.settings.apply(version, []settingEdit{edit(agyDisableAutoUpdateKey, enabled)}, schema, cfg.validateSettings)
		if problem != nil || err != nil {
			t.Fatalf("写入失败: %v %+v", err, problem)
		}
	}
	before := cfg.forHarness("agy")
	agy, pi := cfg.runtimeFingerprint("agy", true), cfg.runtimeFingerprint("pi", true)
	if value, injected := before.settingsEnv[agyDisableAutoUpdateVariable]; injected {
		t.Fatalf("默认不注入: %q", value)
	}
	// 用户自设的环境在开关关闭时应保留；开启时必须用 CLI 接受的小写值。
	t.Setenv(agyDisableAutoUpdateVariable, "TRUE")
	write(0, true)
	if cfg.runtimeFingerprint("agy", true) == agy || cfg.runtimeFingerprint("pi", true) != pi {
		t.Fatal("只标 Antigravity 待重启")
	}
	if got := before.environmentValue(agyDisableAutoUpdateVariable); got != "TRUE" {
		t.Fatalf("运行中入口不应替换启动时选定的环境: %q", got)
	}
	entry := cfg.forHarness("agy")
	if got := entry.environmentValue(agyDisableAutoUpdateVariable); got != "true" {
		t.Fatalf("Antigravity 启动环境缺少开关: %q", got)
	}
	if got := cfg.forHarness("pi").environmentValue(agyDisableAutoUpdateVariable); got != "TRUE" {
		t.Fatalf("不应改动其他 harness 的环境: %q", got)
	}
	if runtime.GOOS != "windows" {
		cli := filepath.Join(cfg.home, "agy")
		if err := os.WriteFile(cli, []byte("#!/bin/sh\n[ \"$1\" = --version ] && [ \"$AGY_CLI_DISABLE_AUTO_UPDATE\" = true ] && echo 'agy 1.5.25'\n"), 0700); err != nil {
			t.Fatal(err)
		}
		if got := probeVersion(context.Background(), cli, entry.environment()); got != "1.5.25" {
			t.Fatalf("版本探测没有收到开关: %q", got)
		}
	}
	write(1, false)
	if cfg.runtimeFingerprint("agy", true) != agy ||
		cfg.forHarness("agy").environmentValue(agyDisableAutoUpdateVariable) != "TRUE" {
		t.Fatal("关掉后应恢复原启动环境")
	}
}
