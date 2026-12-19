//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/slovx2/litch/internal/hostplatform"
)

func TestDualAdapterHomeConcurrentIsolation(t *testing.T) {
	// Unix socket 路径不能超过 100 字节，使用短临时目录
	base, err := os.MkdirTemp("", "litch-iso-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })

	startOne := func(name string) (configuration, context.CancelFunc, chan error) {
		cfg := testConfiguration(t)
		cfg.home = filepath.Join(base, name)
		cfg.harness = ""
		cfg.sshDisabled = true
		for _, entry := range cfg.entries() {
			writeStartFixture(t, entry)
		}
		writeDeviceFixture(t, cfg, "ok", 0)
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- start(ctx, cfg) }()
		deadline := time.Now().Add(15 * time.Second)
		ctlPath := hostplatform.ControlSocketPath(cfg.deviceDirectory())
		for time.Now().Before(deadline) {
			if canDial(cfg.deviceSocket()) && canDial(ctlPath) {
				return cfg, cancel, done
			}
			select {
			case err := <-done:
				t.Fatalf("%s 提前退出: %v", name, err)
			default:
			}
			time.Sleep(30 * time.Millisecond)
		}
		cancel()
		t.Fatalf("%s 聚合面或控制通道未在时限内就绪", name)
		return cfg, cancel, done
	}

	cfgA, cancelA, doneA := startOne("a")
	stoppedA := false
	defer func() {
		if !stoppedA {
			cancelA()
			<-doneA
		}
	}()

	// 即使父进程环境里带着 A 的 LITCH_DEVICE_SOCKET，B 也必须完全落在自己的 home 上
	t.Setenv(deviceSocketEnvironment, cfgA.deviceSocket())
	cfgB, cancelB, doneB := startOne("b")
	stoppedB := false
	defer func() {
		if !stoppedB {
			cancelB()
			<-doneB
		}
	}()

	// 两端控制通道同时可用，且写入 A 的设置不影响 B
	clientA := dialControl(t, cfgA)
	clientB := dialControl(t, cfgB)

	readSettings := func(client *controlClient) (int, map[string]any) {
		raw, callErr := client.call("settings.read", map[string]any{})
		if callErr != nil {
			t.Fatalf("settings.read 失败: %+v", callErr)
		}
		var result struct {
			Snapshot struct {
				Version int            `json:"version"`
				Values  map[string]any `json:"values"`
			} `json:"snapshot"`
		}
		if err := json.Unmarshal(raw, &result); err != nil {
			t.Fatalf("解析 settings.read 失败: %v", err)
		}
		return result.Snapshot.Version, result.Snapshot.Values
	}

	verA, valsA := readSettings(clientA)
	verB, valsB := readSettings(clientB)
	if valsA["processes.limit"] != float64(32) || valsB["processes.limit"] != float64(32) {
		t.Fatalf("初始 processes.limit 不符：A=%v B=%v", valsA["processes.limit"], valsB["processes.limit"])
	}

	if _, writeErr := clientA.call("settings.write", map[string]any{
		"expectedVersion": verA,
		"edits":           []map[string]any{{"key": "processes.limit", "value": 48}},
	}); writeErr != nil {
		t.Fatalf("A settings.write 失败: %+v", writeErr)
	}

	newVerA, newValsA := readSettings(clientA)
	newVerB, newValsB := readSettings(clientB)
	if newVerA <= verA || newValsA["processes.limit"] != float64(48) {
		t.Fatalf("A 设置未更新：ver=%d val=%v", newVerA, newValsA["processes.limit"])
	}
	if newVerB != verB || newValsB["processes.limit"] != float64(32) {
		t.Fatalf("B 设置被 A 污染：ver=%d (want %d) val=%v", newVerB, verB, newValsB["processes.limit"])
	}
	if _, err := os.Stat(settingsPath(cfgA.home)); err != nil {
		t.Fatalf("A 的 settings.json 不存在: %v", err)
	}
	if _, err := os.Stat(settingsPath(cfgB.home)); !os.IsNotExist(err) {
		t.Fatalf("B 的 settings.json 不应被创建: err=%v", err)
	}

	// 停止 B 后，A 的服务、设备锁、控制通道与聚合面仍保持正常
	stoppedB = true
	cancelB()
	if err := <-doneB; err != nil {
		t.Fatalf("停止 B 返回错误: %v", err)
	}
	if !canDial(cfgA.deviceSocket()) {
		t.Fatal("停止 B 后 A 的聚合面不可连")
	}
	_, stillValsA := readSettings(clientA)
	if stillValsA["processes.limit"] != float64(48) {
		t.Fatalf("停止 B 后 A 的设置异常：%v", stillValsA["processes.limit"])
	}
}
