package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"reflect"
	"strings"
	"testing"
)

func testEd25519Key(t *testing.T) (base64URL, pemText string) {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	return base64.RawURLEncoding.EncodeToString(pub), strings.TrimSpace(string(pem.EncodeToMemory(&pem.Block{
		Type:  "PUBLIC KEY",
		Bytes: der,
	})))
}

func testP256PEM(t *testing.T) string {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(pem.EncodeToMemory(&pem.Block{
		Type:  "PUBLIC KEY",
		Bytes: der,
	})))
}

func TestDirectWsDefaultDoesNotForwardArgs(t *testing.T) {
	home := t.TempDir()
	cfg, err := parseConfiguration([]string{"--home", home, "--ssh=off"})
	if err != nil {
		t.Fatalf("默认配置解析失败: %v", err)
	}
	if cfg.directWs.enabled() {
		t.Fatalf("未提供 --direct-ws-* 时不应启用直连 WSS: %+v", cfg.directWs)
	}
	if args := cfg.directWs.arguments(); len(args) != 0 {
		t.Fatalf("默认不应生成任何直连 WSS 参数: %q", args)
	}
	for _, arg := range cfg.launch {
		if strings.HasPrefix(arg, "--direct-ws-") {
			t.Fatalf("默认启动参数不应包含直连 WSS 选项: %q", cfg.launch)
		}
	}
	cmd := (&deviceService{c: cfg}).command(nil)
	for _, arg := range cmd.Args {
		if strings.HasPrefix(arg, "--direct-ws-") {
			t.Fatalf("默认设备进程命令不应包含直连 WSS 参数: %q", cmd.Args)
		}
	}
}

func TestDirectWsParsingOrderAndCommandForwarding(t *testing.T) {
	key1, pemKey := testEd25519Key(t)
	key2, _ := testEd25519Key(t)
	home := t.TempDir()

	cfg, err := parseConfiguration([]string{
		"--home", home,
		"--ssh=off",
		"--direct-ws-issuer", "https://cp-a.example.com",
		"--direct-ws-issuer-key", "k1=" + key1,
		"--direct-ws-port", "8443",
		"--direct-ws-jwks-url", "https://cp.example.com/.well-known/jwks.json",
		"--direct-ws-bind", "0.0.0.0",
		"--direct-ws-issuer-key", key2,
		"--direct-ws-issuer", "https://cp-b.example.com",
		"--direct-ws-admin-scope", "device:admin,ops:admin",
		"--direct-ws-admin-scope", "device:admin",
	})
	if err != nil {
		t.Fatalf("合法直连 WSS 参数解析失败: %v", err)
	}
	wantDirect := []string{
		"--direct-ws-bind", "0.0.0.0",
		"--direct-ws-port", "8443",
		"--direct-ws-jwks-url", "https://cp.example.com/.well-known/jwks.json",
		"--direct-ws-issuer-key", "k1=" + key1,
		"--direct-ws-issuer-key", key2,
		"--direct-ws-issuer", "https://cp-a.example.com",
		"--direct-ws-issuer", "https://cp-b.example.com",
		"--direct-ws-admin-scope", "device:admin",
		"--direct-ws-admin-scope", "ops:admin",
	}
	if got := cfg.directWs.arguments(); !reflect.DeepEqual(got, wantDirect) {
		t.Fatalf("直连 WSS 透传参数顺序或值不对:\n得到 %q\n应为 %q", got, wantDirect)
	}
	// launch 尾部带上同一份直连参数，且可无损再次解析（供 device-start 拉起 start 与升级重放）。
	if tail := cfg.launch[len(cfg.launch)-len(wantDirect):]; !reflect.DeepEqual(tail, wantDirect) {
		t.Fatalf("launch 未保留直连 WSS 参数:\n得到 %q\n应为 %q", cfg.launch, wantDirect)
	}
	again, err := parseConfiguration(append([]string{"--home", t.TempDir()}, cfg.launch...))
	if err != nil || !reflect.DeepEqual(again.launch, cfg.launch) || !reflect.DeepEqual(again.directWs.arguments(), wantDirect) {
		t.Fatalf("launch 无法原样重放: %v\n得到 %q\n应为 %q", err, again.launch, cfg.launch)
	}

	// 设备进程命令行：在 process 参数之后、upstream 参数之前按顺序透传。
	upstream := cfg.forHarness("pi")
	cmd := (&deviceService{c: cfg}).command([]configuration{upstream})
	joined := strings.Join(cmd.Args, "\n")
	wantSegment := strings.Join(wantDirect, "\n")
	if !strings.Contains(joined, wantSegment) {
		t.Fatalf("设备进程命令缺少直连 WSS 参数:\n得到 %q\n应含 %q", cmd.Args, wantDirect)
	}
	directPos := strings.Index(joined, "--direct-ws-bind")
	upstreamPos := strings.Index(joined, "--upstream")
	if directPos < 0 || upstreamPos < 0 || directPos > upstreamPos {
		t.Fatalf("直连 WSS 参数应排在 --upstream 之前: %q", cmd.Args)
	}

	// 仅指定 --direct-ws-port 0（不给 --direct-ws-bind）时，只透传 --direct-ws-port 0。
	portOnly, err := parseConfiguration([]string{"--home", home, "--direct-ws-port", "0"})
	if err != nil {
		t.Fatalf("仅传 --direct-ws-port 0 应合法: %v", err)
	}
	if got := portOnly.directWs.arguments(); !reflect.DeepEqual(got, []string{"--direct-ws-port", "0"}) {
		t.Fatalf("未显式提供 --direct-ws-bind 时不应自动补传: %q", got)
	}

	// 回环 HTTP JWKS URL 与 Ed25519 PEM 公钥均应被接受。
	for _, jwks := range []string{
		"http://127.0.0.1:8080/jwks.json",
		"http://localhost:3000/.well-known/jwks.json",
		"http://[::1]:8080/jwks.json",
	} {
		loopbackCfg, err := parseConfiguration([]string{
			"--home", home,
			"--direct-ws-bind", "::1",
			"--direct-ws-port", "0",
			"--direct-ws-jwks-url", jwks,
			"--direct-ws-issuer-key", pemKey,
		})
		if err != nil {
			t.Fatalf("回环 JWKS URL %q 与 Ed25519 PEM 应合法: %v", jwks, err)
		}
		if loopbackCfg.directWs.jwksURL != jwks {
			t.Fatalf("JWKS URL 未保留: %q", loopbackCfg.directWs.jwksURL)
		}
	}
}

func TestDirectWsRejectsInvalidOptions(t *testing.T) {
	validKey, _ := testEd25519Key(t)
	p256PEM := testP256PEM(t)
	home := t.TempDir()

	cases := []struct {
		name string
		args []string
	}{
		{"仅给 bind 缺 port", []string{"--direct-ws-bind", "127.0.0.1"}},
		{"仅给 jwks-url 缺 port", []string{"--direct-ws-jwks-url", "https://cp.example.com/jwks.json"}},
		{"仅给 issuer-key 缺 port", []string{"--direct-ws-issuer-key", validKey}},
		{"仅给 issuer 缺 port", []string{"--direct-ws-issuer", "https://cp.example.com"}},
		{"空 bind", []string{"--direct-ws-bind", "   ", "--direct-ws-port", "0"}},
		{"bind 含端口", []string{"--direct-ws-bind", "127.0.0.1:8443", "--direct-ws-port", "0"}},
		{"bind 含协议头", []string{"--direct-ws-bind", "http://127.0.0.1", "--direct-ws-port", "0"}},
		{"bind 含空格", []string{"--direct-ws-bind", "127.0.0.1 extra", "--direct-ws-port", "0"}},
		{"负数端口", []string{"--direct-ws-port", "-1"}},
		{"越界端口", []string{"--direct-ws-port", "65536"}},
		{"非数字端口", []string{"--direct-ws-port", "abc"}},
		{"带加号端口", []string{"--direct-ws-port", "+8443"}},
		{"空端口", []string{"--direct-ws-port", ""}},
		{"空 JWKS URL", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "   "}},
		{"非 URL 的 JWKS", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "not-a-url"}},
		{"无主机名 JWKS", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "https://"}},
		{"非法协议 JWKS", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "ftp://127.0.0.1/jwks.json"}},
		{"非回环域名 HTTP JWKS", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "http://cp.example.com/jwks.json"}},
		{"非回环私网 IP HTTP JWKS", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "http://192.168.1.10:8080/jwks.json"}},
		{"0.0.0.0 HTTP JWKS", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "http://0.0.0.0:8080/jwks.json"}},
		{"JWKS 非法端口", []string{"--direct-ws-port", "0", "--direct-ws-jwks-url", "https://cp.example.com:70000/jwks.json"}},
		{"空 issuer-key", []string{"--direct-ws-port", "0", "--direct-ws-issuer-key", "  "}},
		{"缺少 kid 名称", []string{"--direct-ws-port", "0", "--direct-ws-issuer-key", "=" + validKey}},
		{"缺少公钥部分", []string{"--direct-ws-port", "0", "--direct-ws-issuer-key", "k1="}},
		{"非 32 字节公钥", []string{"--direct-ws-port", "0", "--direct-ws-issuer-key", "k1=AAAA"}},
		{"非 base64url 公钥", []string{"--direct-ws-port", "0", "--direct-ws-issuer-key", "k1=not+valid/base64="}},
		{"非 Ed25519 PEM 公钥", []string{"--direct-ws-port", "0", "--direct-ws-issuer-key", p256PEM}},
		{"空 issuer", []string{"--direct-ws-port", "0", "--direct-ws-issuer", "   "}},
		{"含控制字符 issuer", []string{"--direct-ws-port", "0", "--direct-ws-issuer", "https://cp.example.com\n"}},
		{"仅给 admin-scope 缺 port", []string{"--direct-ws-admin-scope", "device:admin"}},
		{"空 admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "   "}},
		{"尾随逗号 admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "device:admin,"}},
		{"含空格 admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "device admin"}},
		{"含控制字符 admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "device:admin\n"}},
		{"受限 restricted admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "restricted"}},
		{"受限前缀 admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "restricted:session"}},
		{"受限后缀 admin-scope", []string{"--direct-ws-port", "0", "--direct-ws-admin-scope", "session:restricted"}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parseConfiguration(append([]string{"--home", home}, tc.args...)); err == nil {
				t.Fatalf("应拒绝非法直连 WSS 参数 %q", tc.args)
			}
		})
	}
}

func TestDirectWsRejectedForNonStartCommands(t *testing.T) {
	home := t.TempDir()
	for _, command := range []string{"init", "serve", "ssh-config", "doctor", "device-stop", "device-proxy"} {
		t.Run(command, func(t *testing.T) {
			err := run(context.Background(), []string{command, "--home", home, "--direct-ws-port", "0"})
			if err == nil || !strings.Contains(err.Error(), "--direct-ws-*") {
				t.Fatalf("%s 不应接受 --direct-ws-* 参数，实际返回: %v", command, err)
			}
		})
	}
}
