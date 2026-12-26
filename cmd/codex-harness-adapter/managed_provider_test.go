package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

func testProvider() managedProvider {
	return managedProvider{Harness: nativeCodex, ID: "test-host", Version: "v1", Default: "fast", BaseURL: "https://example.invalid/v1", Credential: "synthetic-secret",
		Catalog: json.RawMessage(`{"models":[{"slug":"fast","base_instructions":"hello","default_service_tier":"priority","extra":{"future":42}},{"slug":"private","visibility":"hide","base_instructions":"review"}]}`)}
}

func TestManagedCodexPrivateCatalog(t *testing.T) {
	c := testConfiguration(t)
	c.harness = nativeCodex
	p := testProvider()
	c.providers = &providerRegistry{entries: map[string]providerEntry{nativeCodex: {p, true, 1}}}
	t.Setenv("CODEX_HOME", t.TempDir())
	home := c.privateCodexHome()
	if c.environmentValue("CODEX_HOME") != home {
		t.Fatal("宿主目录没有隔离")
	}
	if err := os.MkdirAll(home, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "config.toml")
	if err := os.WriteFile(path, []byte("model_provider='other'\nmodel='old'\nmodel_catalog_json='other.json'\n[model_providers.other]\nname='Other'\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := c.configureManagedCodex(); err != nil {
		t.Fatal(err)
	}
	cfg, err := readProviderFile(path)
	if err != nil || cfg["model_provider"] != p.ID || cfg["model"] != "fast" {
		t.Fatal("当前服务商或默认模型无效", err)
	}
	table := cfg["model_providers"].(map[string]any)[p.ID].(map[string]any)
	if table["env_key"] != managedCodexKey || table["requires_openai_auth"] != false || table["supports_websockets"] != false || table["wire_api"] != "responses" {
		t.Fatal("协议或鉴权设置错误")
	}
	raw, err := os.ReadFile(cfg["model_catalog_json"].(string))
	if err != nil || !bytes.Equal(raw, p.Catalog) {
		t.Fatal("目录不完整", err)
	}
	cmd := codexCommand(c, os.Args[0])
	if !slices.Contains(cmd.Env, managedCodexKey+"="+p.Credential) || !slices.Contains(cmd.Args, `shell_environment_policy.exclude=["LITCH_MANAGED_API_KEY"]`) || strings.Contains(strings.Join(cmd.Args, " "), p.Credential) {
		t.Fatal("凭证注入或过滤错误")
	}
	if slices.Contains(c.environment(), managedCodexKey+"="+p.Credential) {
		t.Fatal("探测环境泄漏")
	}
	p.ID = "another"
	c.providers.entries[nativeCodex] = providerEntry{p, true, 2}
	if err = c.configureManagedCodex(); err != nil {
		t.Fatal(err)
	}
	c.providers.entries[nativeCodex] = providerEntry{p, false, 3}
	if err = c.configureManagedCodex(); err != nil {
		t.Fatal(err)
	}
	cfg, err = readProviderFile(path)
	if err != nil || cfg["model_catalog_json"] != "other.json" || cfg["model"] != "old" || cfg["model_provider"] != "other" || len(cfg["model_providers"].(map[string]any)) != 1 {
		t.Fatal("原配置未恢复", err)
	}
	if entries, err := os.ReadDir(home); err != nil || len(entries) != 1 {
		t.Fatal("遗留托管文件", err)
	}
	if entries, err := os.ReadDir(os.Getenv("CODEX_HOME")); err != nil || len(entries) != 0 {
		t.Fatal("宿主目录被修改", err)
	}
}

func TestManagedControlAuthorizationAndRevision(t *testing.T) {
	c := testConfiguration(t)
	const token = "test-token-that-is-at-least-32-bytes"
	var err error
	c.providers, err = readProviders(strings.NewReader(`{"token":"` + token + `"}`))
	if err != nil {
		t.Fatal(err)
	}
	s := &controlServer{c: c, ctx: context.Background(), manager: newHarnessManager(c), peers: map[net.Conn]*sync.Mutex{}, asks: map[int]*pendingAsk{}}
	p := testProvider()
	params, _ := json.Marshal(struct {
		managedProvider
		Expected int `json:"expectedRevision"`
	}{p, 0})
	req := controlRequest{Method: "managedProvider.configure", Params: params}
	if _, failure := s.providerControl(nil, req); failure == nil {
		t.Fatal("未授权写入")
	}
	req.Token = token
	result, failure := s.providerControl(nil, req)
	if failure != nil {
		t.Fatal(failure)
	}
	data, _ := json.Marshal(result)
	if bytes.Contains(data, []byte(p.Credential)) || bytes.Contains(data, []byte(p.BaseURL)) || bytes.Contains(data, []byte(token)) {
		t.Fatal("返回了敏感数据")
	}
	if _, failure = s.providerControl(nil, req); failure == nil || failure.Reason != "conflict" {
		t.Fatal("接受了过时写入")
	}
	req.Method = "managedProvider.activate"
	req.Params = json.RawMessage(`{"harness":"codex","expectedRevision":1}`)
	if _, failure = s.providerControl(nil, req); failure == nil || failure.Reason != "busy" || c.providers.entry(nativeCodex).active {
		t.Fatal("不确定忙闲时仍激活")
	}
	for _, bad := range []string{"http://example.invalid", "https://user:password@example.invalid", "https://example.invalid/?key=hidden", "https://example.invalid/#hidden"} {
		p.BaseURL = bad
		if p.valid() {
			t.Fatal("接受不安全地址")
		}
	}
}

func TestWorkBuddySecretTransport(t *testing.T) {
	c := testConfiguration(t)
	c.harness = "workbuddy"
	p := managedProvider{Harness: c.harness, Credential: "synthetic-secret"}
	c.providers = &providerRegistry{entries: map[string]providerEntry{c.harness: {p, true, 1}}}
	cmd := exec.Command("node", "--runtime-info")
	cmd.Env = c.environment()
	c.workBuddyInput(cmd)
	if strings.Contains(strings.Join(append(cmd.Args, cmd.Env...), " "), p.Credential) {
		t.Fatal("凭证泄漏到命令或环境")
	}
	raw, err := io.ReadAll(cmd.Stdin)
	if err != nil || !bytes.Contains(raw, []byte(p.Credential)) {
		t.Fatal("管道没有传入配置")
	}
	cmd.Process = &os.Process{Pid: 123}
	for _, pid := range []int{123, 1234} {
		dir := filepath.Join(c.directory(), "host-product-"+strconv.Itoa(pid)+"-test")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "product.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	c.cleanupWorkBuddyInput(cmd)
	entries, err := os.ReadDir(c.directory())
	if err != nil || len(entries) != 1 || entries[0].Name() != "host-product-1234-test" {
		t.Fatal("应只清理本代遗留文件", err)
	}

}
