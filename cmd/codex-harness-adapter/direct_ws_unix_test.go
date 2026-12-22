//go:build !windows

package main

import (
	"slices"
	"strings"
	"syscall"
	"testing"
)

// device-start 显式传入 --direct-ws-* 时，常驻服务、service.Options、控制通道状态以及设备子进程
// （含崩溃重启后）都保留一致的直连参数；不传时设备进程与 service.Options 均不带任何 --direct-ws-*。
func TestDeviceStartForwardsDirectWsOptionsToDeviceAndRestart(t *testing.T) {
	key1, _ := testEd25519Key(t)
	key2, _ := testEd25519Key(t)

	cfg, _ := deviceTestConfiguration(t)
	writeDeviceFixture(t, cfg, "ok", 0)
	t.Cleanup(func() { stopLaunchedService(t, cfg) })

	directArgs := []string{
		"--direct-ws-bind", "127.0.0.1",
		"--direct-ws-port", "8443",
		"--direct-ws-jwks-url", "https://cp.example.com/.well-known/jwks.json",
		"--direct-ws-issuer-key", "k1=" + key1,
		"--direct-ws-issuer-key", key2,
		"--direct-ws-issuer", "https://cp.example.com",
		"--direct-ws-admin-scope", "device:admin",
	}
	args := deviceStartArguments(cfg, append([]string{"--ssh=off"}, directArgs...)...)

	started := parseDeviceStartOutput(t, runCLI(t, "", nil, args...))
	if !started.Ready || !started.Started || started.Service == nil {
		t.Fatalf("device-start 应成功启动并返回服务来历: %+v", started)
	}

	// service.Options、service.json、控制通道 state 均记录完整的直连参数。
	if !containsSubslice(started.Service.Options, directArgs) {
		t.Fatalf("就绪行 service.Options 缺少直连参数:\n得到 %q\n应含 %q", started.Service.Options, directArgs)
	}
	status := awaitServiceReady(t, cfg)
	if status.Service == nil || !containsSubslice(status.Service.Options, directArgs) {
		t.Fatalf("service.json 缺少直连参数: %+v", status.Service)
	}
	state := dialControl(t, cfg).waitState("控制通道上报直连参数", func(s controlState) bool { return s.Service != nil })
	if !containsSubslice(state.Service.Options, directArgs) {
		t.Fatalf("控制通道 state.Service.Options 缺少直连参数: %q", state.Service.Options)
	}

	// 设备子进程实际收到了完全一致的 --direct-ws-* 参数。
	firstArgv := deviceFixtureArguments(t, cfg)
	if !containsSubslice(firstArgv, directArgs) {
		t.Fatalf("设备进程启动参数缺少直连 WSS 选项:\n得到 %q\n应含 %q", firstArgv, directArgs)
	}

	// 杀掉设备子进程后，自动重启仍原样透传相同的 --direct-ws-* 参数。
	firstPIDs := deviceFixturePIDs(cfg)
	if len(firstPIDs) != 1 {
		t.Fatalf("设备进程应仅启动一次: %v", firstPIDs)
	}
	if err := syscall.Kill(firstPIDs[0], syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "设备进程重启并就绪", func() bool {
		current, ok := readServiceStatus(cfg)
		return len(deviceFixturePIDs(cfg)) == 2 && ok && current.State == "ready" && canDial(cfg.deviceSocket())
	})
	restartedArgv := deviceFixtureArguments(t, cfg)
	if !containsSubslice(restartedArgv, directArgs) {
		t.Fatalf("设备进程重启后丢失了直连 WSS 选项:\n得到 %q\n应含 %q", restartedArgv, directArgs)
	}
}

func TestDeviceStartWithoutDirectWsPassesNoDirectWsArgs(t *testing.T) {
	cfg, _ := deviceTestConfiguration(t)
	writeDeviceFixture(t, cfg, "ok", 0)
	t.Cleanup(func() { stopLaunchedService(t, cfg) })

	started := parseDeviceStartOutput(t, runCLI(t, "", nil, deviceStartArguments(cfg, "--ssh=off")...))
	if !started.Ready || !started.Started || started.Service == nil {
		t.Fatalf("默认 device-start 应成功: %+v", started)
	}
	awaitServiceReady(t, cfg)
	for _, arg := range started.Service.Options {
		if strings.HasPrefix(arg, "--direct-ws-") {
			t.Fatalf("未传直连参数时 service.Options 不应含 --direct-ws-*: %q", started.Service.Options)
		}
	}
	for _, arg := range deviceFixtureArguments(t, cfg) {
		if strings.HasPrefix(arg, "--direct-ws-") {
			t.Fatalf("未传直连参数时设备进程参数不应含 --direct-ws-*: %q", deviceFixtureArguments(t, cfg))
		}
	}
}

func containsSubslice(haystack, needle []string) bool {
	if len(needle) == 0 {
		return true
	}
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if slices.Equal(haystack[i:i+len(needle)], needle) {
			return true
		}
	}
	return false
}
