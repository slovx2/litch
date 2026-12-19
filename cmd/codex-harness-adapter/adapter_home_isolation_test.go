package main

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/slovx2/litch/internal/hostplatform"
)

func countEnvEntries(env []string, key string) (string, int) {
	count := 0
	value := ""
	for _, entry := range env {
		name, v, ok := strings.Cut(entry, "=")
		if ok && name == key {
			count++
			value = v
		}
	}
	return value, count
}

func TestAdapterHomeIsolationPathsAndEnv(t *testing.T) {
	base := t.TempDir()
	homeA := filepath.Join(base, "home-a")
	homeB := filepath.Join(base, "home-b")

	cfgA, err := parseConfiguration([]string{"--home", homeA, "--ssh=off"})
	if err != nil {
		t.Fatalf("parseConfiguration(homeA): %v", err)
	}
	cfgB, err := parseConfiguration([]string{"--home", homeB, "--ssh=off"})
	if err != nil {
		t.Fatalf("parseConfiguration(homeB): %v", err)
	}

	// 两个 adapterHome 的设备目录、套接字/命名管道、控制通道、设置文件、日志与自启标识必须全部互异
	pairs := [][3]string{
		{"deviceDirectory", cfgA.deviceDirectory(), cfgB.deviceDirectory()},
		{"deviceSocket", cfgA.deviceSocket(), cfgB.deviceSocket()},
		{"deviceProxySocket", cfgA.deviceProxySocket(), cfgB.deviceProxySocket()},
		{"controlSocket", hostplatform.ControlSocketPath(cfgA.deviceDirectory()), hostplatform.ControlSocketPath(cfgB.deviceDirectory())},
		{"settingsPath", settingsPath(cfgA.home), settingsPath(cfgB.home)},
		{"logsDirectory", cfgA.logsDirectory(), cfgB.logsDirectory()},
		{"serviceStatusPath", cfgA.serviceStatusPath(), cfgB.serviceStatusPath()},
		{"autostartIdentity", autostartIdentity(cfgA.home), autostartIdentity(cfgB.home)},
	}
	for _, pair := range pairs {
		if pair[1] == pair[2] {
			t.Errorf("%s 未按 adapterHome 隔离：两端均为 %q", pair[0], pair[1])
		}
	}

	// 每个受管引擎的状态目录、套接字/命名管道与环境变量也必须隔离
	for _, id := range adapterHarnesses {
		entryA := cfgA.forHarness(id)
		entryB := cfgB.forHarness(id)
		if entryA.directory() == entryB.directory() {
			t.Errorf("harness %s directory 未隔离：%q", id, entryA.directory())
		}
		if entryA.socket() == entryB.socket() {
			t.Errorf("harness %s socket 未隔离：%q", id, entryA.socket())
		}
		spec := specOf(id)
		t.Setenv(deviceSocketEnvironment, cfgA.deviceSocket())
		if spec.homeVariable != "" {
			t.Setenv(spec.homeVariable, entryA.directory())
		}
		envB := entryB.baseEnvironment()
		if got, count := countEnvEntries(envB, deviceSocketEnvironment); count != 1 || got != cfgB.deviceSocket() {
			t.Errorf("harness %s LITCH_DEVICE_SOCKET 未隔离：got=%q count=%d want=%q", id, got, count, cfgB.deviceSocket())
		}
		if spec.homeVariable != "" {
			if got, count := countEnvEntries(envB, spec.homeVariable); count != 1 || got != entryB.directory() {
				t.Errorf("harness %s %s 未隔离：got=%q count=%d want=%q", id, spec.homeVariable, got, count, entryB.directory())
			}
		}
		if got, count := countEnvEntries(envB, "CODEX_HOME"); count != 1 || got != filepath.Join(entryB.directory(), "codex") {
			t.Errorf("harness %s CODEX_HOME 未隔离：got=%q count=%d", id, got, count)
		}
	}

	// serviceEnvironment 必须剔除父环境带入的另一份 adapterHome 的内部套接字与运行根目录变量
	t.Setenv(deviceSocketEnvironment, cfgA.deviceSocket())
	t.Setenv(deviceRuntimeRootEnvironment, "/foreign/root")
	t.Setenv(deviceProxySocketEnvironment, cfgA.deviceProxySocket())
	t.Setenv(logDirEnvironment, cfgA.logsDirectory())
	serviceEnvB := cfgB.serviceEnvironment()
	if got, count := countEnvEntries(serviceEnvB, deviceSocketEnvironment); count != 1 || got != cfgB.deviceSocket() {
		t.Errorf("serviceEnvironment LITCH_DEVICE_SOCKET 错误：got=%q count=%d want=%q", got, count, cfgB.deviceSocket())
	}
	if _, count := countEnvEntries(serviceEnvB, deviceRuntimeRootEnvironment); count != 0 {
		t.Errorf("serviceEnvironment 泄漏了父进程的 %s", deviceRuntimeRootEnvironment)
	}
	if _, count := countEnvEntries(serviceEnvB, deviceProxySocketEnvironment); count != 0 {
		t.Errorf("serviceEnvironment 泄漏了父进程的 %s", deviceProxySocketEnvironment)
	}
	if got, count := countEnvEntries(serviceEnvB, logDirEnvironment); count != 1 || got != cfgB.logsDirectory() {
		t.Errorf("serviceEnvironment 日志目录错误：got=%q count=%d want=%q", got, count, cfgB.logsDirectory())
	}
}
