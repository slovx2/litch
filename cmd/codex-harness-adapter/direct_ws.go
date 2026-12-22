package main

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

// directWsOptions 保存可选直连 WSS/TLS 入口的命令行参数。
// 默认全部为空，不向设备进程透传任何 --direct-ws-* 参数，保持默认不监听。
type directWsOptions struct {
	bindSet     bool
	bind        string
	portSet     bool
	port        int
	jwksURL     string
	issuerKeys  []string
	issuers     []string
	adminScopes []string
}

func (d directWsOptions) enabled() bool {
	return d.bindSet || d.portSet || d.jwksURL != "" || len(d.issuerKeys) > 0 || len(d.issuers) > 0 || len(d.adminScopes) > 0
}

// arguments 按固定顺序输出显式提供的 --direct-ws-* 参数；未启用时返回 nil。
// 同一套参数名与 packages/device/src/args.mts 完全一致，既用于 device-start 拉起 start / service.Options，
// 也用于 start 拉起设备子进程。
func (d directWsOptions) arguments() []string {
	if !d.enabled() {
		return nil
	}
	args := []string{}
	if d.bindSet {
		args = append(args, "--direct-ws-bind", d.bind)
	}
	if d.portSet {
		args = append(args, "--direct-ws-port", strconv.Itoa(d.port))
	}
	if d.jwksURL != "" {
		args = append(args, "--direct-ws-jwks-url", d.jwksURL)
	}
	for _, key := range d.issuerKeys {
		args = append(args, "--direct-ws-issuer-key", key)
	}
	for _, issuer := range d.issuers {
		args = append(args, "--direct-ws-issuer", issuer)
	}
	for _, scope := range d.adminScopes {
		args = append(args, "--direct-ws-admin-scope", scope)
	}
	return args
}

// directWsStringFlag 记录单值选项是否被显式传入，避免空值或 0 与“未提供”混淆。
type directWsStringFlag struct {
	set   bool
	value string
}

func (f *directWsStringFlag) String() string { return f.value }
func (f *directWsStringFlag) Set(value string) error {
	f.set = true
	f.value = value
	return nil
}

// directWsListFlag 收集可重复的选项值，保留传入顺序。
type directWsListFlag struct {
	values []string
}

func (f *directWsListFlag) String() string { return strings.Join(f.values, ",") }
func (f *directWsListFlag) Set(value string) error {
	f.values = append(f.values, value)
	return nil
}

type directWsFlags struct {
	bind        directWsStringFlag
	port        directWsStringFlag
	jwksURL     directWsStringFlag
	issuerKeys  directWsListFlag
	issuers     directWsListFlag
	adminScopes directWsListFlag
}

func registerDirectWsFlags(flags *flag.FlagSet) *directWsFlags {
	raw := &directWsFlags{}
	flags.Var(&raw.bind, "direct-ws-bind", tr("可选直连 WSS 监听地址（例如 127.0.0.1 或 0.0.0.0）", "optional direct WSS listen address (for example 127.0.0.1 or 0.0.0.0)"))
	flags.Var(&raw.port, "direct-ws-port", tr("可选直连 WSS 监听端口（0 到 65535；0 由系统分配，启用直连 WSS 时必选）", "optional direct WSS listen port (0 to 65535; 0 for an ephemeral port, required when enabling direct WSS)"))
	flags.Var(&raw.jwksURL, "direct-ws-jwks-url", tr("可选直连 WSS 控制面 JWKS 刷新地址（非回环地址须使用 https）", "optional control-plane JWKS URL for direct WSS (must use https unless loopback)"))
	flags.Var(&raw.issuerKeys, "direct-ws-issuer-key", tr("可选直连 WSS 静态 Ed25519 公钥（[kid=]base64url，可重复）", "optional static Ed25519 public key for direct WSS ([kid=]base64url, repeatable)"))
	flags.Var(&raw.issuers, "direct-ws-issuer", tr("可选直连 WSS 允许签发者（可重复）", "optional allowed issuer for direct WSS (repeatable)"))
	flags.Var(&raw.adminScopes, "direct-ws-admin-scope", tr("可选直连 WSS 远端拥有者管理员 scope（可重复或逗号分隔；默认关闭）", "optional admin scope for remote direct WSS owner connections (repeatable or comma-separated; off by default)"))
	return raw
}

func (f *directWsFlags) validate() (directWsOptions, error) {
	hasAny := f.bind.set || f.port.set || f.jwksURL.set || len(f.issuerKeys.values) > 0 || len(f.issuers.values) > 0 || len(f.adminScopes.values) > 0
	if !hasAny {
		return directWsOptions{}, nil
	}
	var out directWsOptions
	if f.bind.set {
		bind, err := validateDirectWsBind(f.bind.value)
		if err != nil {
			return directWsOptions{}, err
		}
		out.bindSet = true
		out.bind = bind
	}
	if !f.port.set {
		return directWsOptions{}, errors.New(tr("启用直连 WSS 时必须指定 --direct-ws-port", "--direct-ws-port is required when enabling direct WSS"))
	}
	port, err := validateDirectWsPort(f.port.value)
	if err != nil {
		return directWsOptions{}, err
	}
	out.portSet = true
	out.port = port
	if f.jwksURL.set {
		jwksURL, err := validateDirectWsJwksURL(f.jwksURL.value)
		if err != nil {
			return directWsOptions{}, err
		}
		out.jwksURL = jwksURL
	}
	for _, rawKey := range f.issuerKeys.values {
		key, err := validateDirectWsIssuerKey(rawKey)
		if err != nil {
			return directWsOptions{}, err
		}
		out.issuerKeys = append(out.issuerKeys, key)
	}
	for _, rawIssuer := range f.issuers.values {
		issuer, err := validateDirectWsIssuer(rawIssuer)
		if err != nil {
			return directWsOptions{}, err
		}
		out.issuers = append(out.issuers, issuer)
	}
	seenAdminScopes := map[string]struct{}{}
	for _, rawScope := range f.adminScopes.values {
		scopes, err := validateDirectWsAdminScope(rawScope)
		if err != nil {
			return directWsOptions{}, err
		}
		for _, scope := range scopes {
			if _, exists := seenAdminScopes[scope]; exists {
				continue
			}
			seenAdminScopes[scope] = struct{}{}
			out.adminScopes = append(out.adminScopes, scope)
		}
	}
	return out, nil
}

func hasControlOrSpace(value string) bool {
	for _, r := range value {
		if r <= 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

func hasControlChar(value string) bool {
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

func parseDecimalInRange(raw string, minValue, maxValue int) (int, bool) {
	if raw == "" {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < minValue || value > maxValue {
		return 0, false
	}
	return value, true
}

func validateDirectWsBind(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", errors.New(tr("--direct-ws-bind 不能为空", "--direct-ws-bind must not be empty"))
	}
	if hasControlOrSpace(value) {
		return "", fmt.Errorf(tr("--direct-ws-bind 不是有效的监听地址: %q", "--direct-ws-bind is not a valid listen address: %q"), raw)
	}
	if _, err := netip.ParseAddr(value); err == nil {
		return value, nil
	}
	if !isValidBindHostname(value) {
		return "", fmt.Errorf(tr("--direct-ws-bind 不是有效的监听地址: %q", "--direct-ws-bind is not a valid listen address: %q"), raw)
	}
	return value, nil
}

func isValidBindHostname(host string) bool {
	if len(host) == 0 || len(host) > 253 {
		return false
	}
	labels := strings.Split(host, ".")
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			c := label[i]
			if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-') {
				return false
			}
		}
	}
	return true
}

func validateDirectWsPort(raw string) (int, error) {
	port, ok := parseDecimalInRange(raw, 0, 65535)
	if !ok {
		return 0, fmt.Errorf(tr("--direct-ws-port 必须是 0 到 65535 之间的整数，收到的是 %q", "--direct-ws-port must be an integer between 0 and 65535, got %q"), raw)
	}
	return port, nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	addr, err := netip.ParseAddr(host)
	return err == nil && addr.IsLoopback()
}

func validateDirectWsJwksURL(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", errors.New(tr("--direct-ws-jwks-url 不能为空", "--direct-ws-jwks-url must not be empty"))
	}
	if hasControlOrSpace(value) {
		return "", fmt.Errorf(tr("--direct-ws-jwks-url 不是有效的 URL: %q", "--direct-ws-jwks-url is not a valid URL: %q"), raw)
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" {
		return "", fmt.Errorf(tr("--direct-ws-jwks-url 不是有效的 URL: %q", "--direct-ws-jwks-url is not a valid URL: %q"), raw)
	}
	host := parsed.Hostname()
	if host == "" {
		return "", fmt.Errorf(tr("--direct-ws-jwks-url 缺少主机名: %q", "--direct-ws-jwks-url is missing a host: %q"), raw)
	}
	if portText := parsed.Port(); portText != "" {
		if _, ok := parseDecimalInRange(portText, 1, 65535); !ok {
			return "", fmt.Errorf(tr("--direct-ws-jwks-url 端口无效: %q", "--direct-ws-jwks-url has an invalid port: %q"), raw)
		}
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		return value, nil
	case "http":
		if !isLoopbackHost(host) {
			return "", errors.New(tr("--direct-ws-jwks-url 仅在回环地址上允许使用 http，其余地址必须使用 https", "--direct-ws-jwks-url must use https unless the host is loopback"))
		}
		return value, nil
	default:
		return "", errors.New(tr("--direct-ws-jwks-url 必须是合法的 https（或回环 http）URL", "--direct-ws-jwks-url must be a valid https (or loopback http) URL"))
	}
}

func validateDirectWsIssuerKey(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", errors.New(tr("--direct-ws-issuer-key 不能为空", "--direct-ws-issuer-key must not be empty"))
	}
	if strings.HasPrefix(value, "=") {
		return "", fmt.Errorf(tr("--direct-ws-issuer-key 缺少 kid 名称: %q", "--direct-ws-issuer-key is missing a kid before '=': %q"), raw)
	}
	if strings.HasPrefix(value, "-----BEGIN ") {
		if err := validateEd25519PEM(value); err != nil {
			return "", fmt.Errorf(tr("--direct-ws-issuer-key 不是有效的 Ed25519 公钥: %w", "--direct-ws-issuer-key is not a valid Ed25519 public key: %w"), err)
		}
		return value, nil
	}
	if kid, keyPart, hasEq := strings.Cut(value, "="); hasEq {
		kid = strings.TrimSpace(kid)
		keyPart = strings.TrimSpace(keyPart)
		if kid == "" || hasControlOrSpace(kid) || keyPart == "" {
			return "", fmt.Errorf(tr("--direct-ws-issuer-key 格式应为 [kid=]base64url: %q", "--direct-ws-issuer-key must use [kid=]base64url: %q"), raw)
		}
		if err := validateEd25519KeyText(keyPart); err != nil {
			return "", fmt.Errorf(tr("--direct-ws-issuer-key 不是有效的 Ed25519 公钥: %w", "--direct-ws-issuer-key is not a valid Ed25519 public key: %w"), err)
		}
		return kid + "=" + keyPart, nil
	}
	if err := validateEd25519KeyText(value); err != nil {
		return "", fmt.Errorf(tr("--direct-ws-issuer-key 不是有效的 Ed25519 公钥: %w", "--direct-ws-issuer-key is not a valid Ed25519 public key: %w"), err)
	}
	return value, nil
}

func validateEd25519KeyText(value string) error {
	if strings.HasPrefix(value, "-----BEGIN ") {
		return validateEd25519PEM(value)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || len(decoded) != ed25519.PublicKeySize {
		return errors.New(tr("需要 32 字节 base64url 编码或 Ed25519 PEM 公钥", "expected a 32-byte base64url key or Ed25519 PEM public key"))
	}
	return nil
}

func validateEd25519PEM(value string) error {
	block, _ := pem.Decode([]byte(value))
	if block == nil {
		return errors.New(tr("无法解析 PEM 公钥", "failed to decode PEM public key"))
	}
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return err
	}
	if _, ok := pub.(ed25519.PublicKey); !ok {
		return errors.New(tr("PEM 不是 Ed25519 公钥", "PEM key is not Ed25519"))
	}
	return nil
}

func validateDirectWsIssuer(raw string) (string, error) {
	if hasControlChar(raw) {
		return "", fmt.Errorf(tr("--direct-ws-issuer 无效: %q", "--direct-ws-issuer is invalid: %q"), raw)
	}
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", fmt.Errorf(tr("--direct-ws-issuer 无效: %q", "--direct-ws-issuer is invalid: %q"), raw)
	}
	return value, nil
}

func isRestrictedDirectWsScope(scope string) bool {
	lower := strings.ToLower(strings.TrimSpace(scope))
	return lower == "restricted" || strings.HasPrefix(lower, "restricted:") || strings.HasSuffix(lower, ":restricted")
}

func validateDirectWsAdminScope(raw string) ([]string, error) {
	if hasControlChar(raw) || strings.TrimSpace(raw) == "" {
		return nil, fmt.Errorf(tr("--direct-ws-admin-scope 无效: %q", "--direct-ws-admin-scope is invalid: %q"), raw)
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		scope := strings.TrimSpace(part)
		if scope == "" || hasControlOrSpace(scope) {
			return nil, fmt.Errorf(tr("--direct-ws-admin-scope 包含无效 scope: %q", "--direct-ws-admin-scope contains an invalid scope: %q"), raw)
		}
		if isRestrictedDirectWsScope(scope) {
			return nil, fmt.Errorf(tr("--direct-ws-admin-scope 不能使用受限会话 scope: %q", "--direct-ws-admin-scope must not use a restricted scope: %q"), scope)
		}
		out = append(out, scope)
	}
	return out, nil
}
