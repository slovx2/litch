package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
	"time"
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
	cmd, err := codexCommand(c, os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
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

func TestManagedProbeNeverLogsRawOutput(t *testing.T) {
	c := testConfiguration(t)
	c.harness = "workbuddy"
	p := managedProvider{Harness: c.harness, Credential: "sentinel-probe-only"}
	c.providers = &providerRegistry{entries: map[string]providerEntry{c.harness: {p, true, 1}}}
	if err := os.MkdirAll(filepath.Dir(c.adapter()), 0700); err != nil {
		t.Fatal(err)
	}
	for _, exit := range []int{0, 1} {
		fixture := `let raw='';for await(const part of process.stdin)raw+=part
const {credential}=JSON.parse(raw)
process.stderr.write("stderr-"+credential)
process.stdout.write(JSON.stringify({engine:"workbuddy",nodeVersion:"24.0.0",protocolVersion:"1",unexpected:"stdout-"+credential}))
process.exitCode=` + strconv.Itoa(exit)
		if err := os.WriteFile(c.adapter(), []byte(fixture), 0600); err != nil {
			t.Fatal(err)
		}
		_, err := inspectRuntime(context.Background(), c)
		if (err == nil) != (exit == 0) || (err != nil && strings.Contains(err.Error(), p.Credential)) {
			t.Fatal("探测结果不符合预期")
		}
	}
	log, err := os.ReadFile(filepath.Join(c.harnessLogDirectory(), "diagnostics.log"))
	if err != nil || bytes.Contains(log, []byte(p.Credential)) || !bytes.Contains(log, []byte("managedProbe=failed")) || !bytes.Contains(log, []byte("managedProbe=ok")) {
		t.Fatal("托管诊断日志包含原文或缺失固定状态", err)
	}
}

func TestManagedCodexFailedSwitch(t *testing.T) {
	for _, target := range []string{"provider-next.json", "config.toml"} {
		t.Run(target, func(t *testing.T) {
			c := testConfiguration(t)
			c.harness = nativeCodex
			p := testProvider()
			c.providers = &providerRegistry{entries: map[string]providerEntry{nativeCodex: {p, true, 1}}}
			if err := c.configureManagedCodex(); err != nil {
				t.Fatal(err)
			}
			home := c.privateCodexHome()
			snapshot := func() map[string]string {
				files, err := os.ReadDir(home)
				if err != nil {
					t.Fatal(err)
				}
				out := map[string]string{}
				for _, f := range files {
					raw, err := os.ReadFile(filepath.Join(home, f.Name()))
					if err != nil {
						t.Fatal(err)
					}
					out[f.Name()] = string(raw)
				}
				return out
			}
			original := snapshot()
			previous := c.providers.entry(nativeCodex)
			if c.providers.rollbackCodex(providerEntry{}, 1) {
				t.Fatal("已提交代不应回滚")
			}
			p.ID = "next"
			p.Catalog = bytes.ReplaceAll(p.Catalog, []byte("hello"), []byte("different"))
			c.providers.entries[nativeCodex] = providerEntry{p, true, 2}
			failure := errors.New("write failed")
			err := c.commitManagedCodex(func(path string, raw []byte) error {
				if filepath.Base(path) == target {
					return failure
				}
				return writeProviderFile(path, raw)
			})
			if !errors.Is(err, failure) {
				t.Fatal("未触发写入失败")
			}
			if !c.providers.rollbackCodex(previous, 2) || c.providers.entry(nativeCodex).provider.ID != previous.provider.ID || c.providers.entry(nativeCodex).revision != 2 {
				t.Fatal("未恢复内存服务商或修订号倒退")
			}
			after := snapshot()
			if len(after) != len(original) {
				t.Fatal("有残留文件")
			}
			for name, data := range original {
				if after[name] != data {
					t.Fatal("旧代文件已改变", name)
				}
			}
			c.providers.entries[nativeCodex] = providerEntry{p, false, 3}
			if err := c.configureManagedCodex(); err != nil {
				t.Fatal(err)
			}
			if files := snapshot(); len(files) != 1 || files["config.toml"] != "" {
				t.Fatal("停用后遗留旧表或旧目录")
			}
		})
	}
}

func TestManagedCodexShellExclusions(t *testing.T) {
	c := testConfiguration(t)
	c.harness = nativeCodex
	p := testProvider()
	c.providers = &providerRegistry{entries: map[string]providerEntry{nativeCodex: {p, true, 1}}}
	home := c.privateCodexHome()
	if err := os.MkdirAll(home, 0700); err != nil {
		t.Fatal(err)
	}
	config := "[shell_environment_policy]\nexclude=['FIXTURE_PRIVATE_*','EXISTING']\n"
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	if err := c.configureManagedCodex(); err != nil {
		t.Fatal(err)
	}
	command, err := codexCommand(c, os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(command.Args, `shell_environment_policy.exclude=["FIXTURE_PRIVATE_*","EXISTING","LITCH_MANAGED_API_KEY"]`) {
		t.Fatal("原有环境排除规则丢失")
	}
	t.Run("真实隔离命令", func(t *testing.T) {
		cli := os.Getenv("CHA_CODEX_CLI")
		if cli == "" {
			t.Skip("未指定隔离 Codex CLI")
		}
		// 用同版内置的完整目录替换单测的精简样本，不改托管配置；不发模型请求。
		env := []string{"HOME=" + home, "USERPROFILE=" + home, "CODEX_HOME=" + home, "PATH=" + os.Getenv("PATH"),
			"HTTPS_PROXY=http://127.0.0.1:9", "HTTP_PROXY=http://127.0.0.1:9"}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		bundled := exec.CommandContext(ctx, cli, "debug", "models", "--bundled")
		bundled.Dir = home
		bundled.Env = append(env, "CODEX_HOME="+t.TempDir())
		catalog, err := bundled.Output()
		if err != nil {
			t.Fatal(err)
		}
		if err := writeProviderFile(filepath.Join(home, "provider-catalog.json"), catalog); err != nil {
			t.Fatal(err)
		}
		cmd, err := codexCommand(c, cli)
		if err != nil {
			t.Fatal(err)
		}
		for i, arg := range cmd.Args {
			if strings.HasPrefix(arg, "unix://") {
				cmd.Args[i] = "stdio://"
			}
		}
		cmd.Dir = home
		cmd.Env = append(env, "FIXTURE_PRIVATE_VALUE=hidden", "EXISTING=hidden", "FIXTURE_ALLOWED=visible", managedCodexKey+"="+envValue(cmd.Env, managedCodexKey))
		if envValue(cmd.Env, managedCodexKey) != p.Credential {
			t.Fatal("没有向 Codex 注入测试标记")
		}
		in, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		timer := time.AfterFunc(15*time.Second, func() { _ = cmd.Process.Kill() })
		defer func() { _ = in.Close(); _ = cmd.Wait(); timer.Stop() }()
		enc, dec := json.NewEncoder(in), json.NewDecoder(out)
		call := func(id int, method string, params any) map[string]any {
			if err := enc.Encode(map[string]any{"id": id, "method": method, "params": params}); err != nil {
				t.Fatal(err)
			}
			for {
				var frame struct {
					ID     int
					Result map[string]any
					Error  json.RawMessage
				}
				if err := dec.Decode(&frame); err != nil {
					t.Fatal(err)
				}
				if frame.ID != id {
					continue
				}
				if len(frame.Error) > 0 {
					t.Fatal("请求失败", method)
				}
				return frame.Result
			}
		}
		call(1, "initialize", map[string]any{"clientInfo": map[string]string{"name": "test", "version": "1.0.0"}, "capabilities": map[string]bool{"experimentalApi": true}})
		result := call(2, "command/exec", map[string]any{"cwd": home, "sandboxPolicy": map[string]string{"type": "dangerFullAccess"}, "command": []string{"node", "-e", `const e=process.env; console.log([!!e.LITCH_MANAGED_API_KEY,!!e.FIXTURE_PRIVATE_VALUE,!!e.EXISTING,e.FIXTURE_ALLOWED==='visible'].join(','))`}})
		stdout, _ := result["stdout"].(string)
		if result["exitCode"] != float64(0) || strings.TrimSpace(stdout) != "false,false,false,true" {
			t.Fatal("命令环境过滤不符合预期")
		}
	})
}
