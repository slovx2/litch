package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 主控令牌仅从前台服务的启动管道读入。不进启动参数、环境、设置、快照和日志。
type providerRegistry struct {
	token   string
	change  sync.Mutex
	mu      sync.RWMutex
	entries map[string]providerEntry
	// 只在 config.toml 原子发布成功后推进，用于区分写盘失败和引擎启动失败。
	codexCommitted int
}

type providerEntry struct {
	provider managedProvider
	active   bool
	revision int
}

type managedModel struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	API       string `json:"api"`
	Input     int    `json:"maxInputTokens"`
	Output    int    `json:"maxOutputTokens"`
	Tools     bool   `json:"supportsToolCall"`
	Reasoning bool   `json:"supportsReasoning"`
}
type managedProvider struct {
	Harness    string          `json:"harness"`
	ID         string          `json:"providerId"`
	Version    string          `json:"catalogVersion"`
	BaseURL    string          `json:"baseUrl"`
	Default    string          `json:"defaultModel"`
	Credential string          `json:"credential"`
	Catalog    json.RawMessage `json:"catalog,omitempty"`
	Models     []managedModel  `json:"models,omitempty"`
}

var providerName = regexp.MustCompile("^[a-zA-Z0-9_-]{1,80}$")
var providerVersion = regexp.MustCompile("^[a-zA-Z0-9._:-]{1,128}$")

func (p managedProvider) valid() bool {
	u, err := url.Parse(p.BaseURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(p.BaseURL, "?#") ||
		!providerName.MatchString(p.ID) || !providerVersion.MatchString(p.Version) ||
		strings.TrimSpace(p.Credential) == "" || strings.ContainsAny(p.Credential, "\r\n\x00") || strings.Contains(p.BaseURL, p.Credential) {
		return false
	}
	if len(p.Credential) > 65536 || p.ID == p.Credential || p.Version == p.Credential || p.Default == p.Credential {
		return false
	}
	ids := map[string]bool{}
	switch p.Harness {
	case nativeCodex:
		var catalog struct {
			Models []struct {
				Slug         string `json:"slug"`
				Instructions string `json:"base_instructions"`
				Messages     struct {
					Template string `json:"instructions_template"`
				} `json:"model_messages"`
			} `json:"models"`
		}
		if len(p.Models) > 0 || json.Unmarshal(p.Catalog, &catalog) != nil {
			return false
		}
		for _, m := range catalog.Models {
			if m.Slug == "" || m.Slug == p.Credential || ids[m.Slug] || (m.Instructions == "" && m.Messages.Template == "") {
				return false
			}
			ids[m.Slug] = true
		}
	case "workbuddy":
		if len(p.Catalog) > 0 {
			return false
		}
		for _, m := range p.Models {
			if m.ID == "" || m.ID == p.Credential || m.Name == p.Credential || ids[m.ID] || m.Name == "" || (m.API != "responses" && m.API != "chat") || m.Input <= 0 || m.Output <= 0 {
				return false
			}
			ids[m.ID] = true
		}
	default:
		return false
	}
	return ids[p.Default]
}

func readProviders(r io.Reader) (*providerRegistry, error) {
	var boot struct {
		Token     string            `json:"token"`
		Providers []managedProvider `json:"providers"`
	}
	invalid := errors.New(tr("托管服务商启动配置无效", "Invalid managed provider bootstrap"))
	data, err := io.ReadAll(io.LimitReader(r, controlLineLimit+1))
	if err != nil || len(data) > controlLineLimit || json.Unmarshal(data, &boot) != nil || len(boot.Token) < 32 {
		return nil, invalid
	}
	reg := &providerRegistry{token: boot.Token, entries: map[string]providerEntry{}}
	for _, p := range boot.Providers {
		if !p.valid() || p.Credential == boot.Token || reg.entries[p.Harness].active {
			return nil, invalid
		}
		reg.entries[p.Harness] = providerEntry{p, true, 1}
	}
	return reg, nil
}

func (r *providerRegistry) entry(id string) providerEntry {
	if r == nil {
		return providerEntry{}
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.entries[id]
}

// 主控和磁盘不能指向不同的服务商。写盘失败时保留上一份内存配置，不自动启动或重放回合。
func (r *providerRegistry) rollbackCodex(previous providerEntry, revision int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.codexCommitted == revision || r.entries[nativeCodex].revision != revision {
		return false
	}
	previous.revision = revision
	r.entries[nativeCodex] = previous
	return true
}

// 同样的管道用于 --runtime-info 与实际服务。不要把密钥放到 agent 或其工具的环境中。
func (c configuration) workBuddyInput(cmd *exec.Cmd) {
	if c.harness != "workbuddy" {
		return
	}
	e := c.providers.entry(c.harness)
	if !e.active {
		return
	}
	data, _ := json.Marshal(e.provider)
	cmd.Args = append(cmd.Args, "--managed-provider-stdin")
	cmd.Stdin = bytes.NewReader(data)
}

// 外层探测超时可能直接强杀 Node，来不及执行 finally。只收本次进程的产品文件，
// 不碰并发的探测、其他目录或链接；正常握手时 Node 已在创建会话前删除了它。
func (c configuration) cleanupWorkBuddyInput(cmd *exec.Cmd) {
	if c.providers == nil || c.harness != "workbuddy" || cmd.Process == nil || cmd.Stdin == nil {
		return
	}
	root, err := os.OpenRoot(c.directory())
	if err != nil {
		return
	}
	defer root.Close()
	prefix := "host-product-" + strconv.Itoa(cmd.Process.Pid) + "-"
	entries, _ := os.ReadDir(c.directory())
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(entry.Name(), prefix) {
			_ = root.Remove(filepath.Join(entry.Name(), "product.json"))
			_ = root.Remove(entry.Name())
		}
	}
}

// 只把设备重校验输入所需的非敏感字段给设备进程。
type providerView struct {
	Revision int                 `json:"revision"`
	ID       string              `json:"id,omitempty"`
	Default  string              `json:"defaultModel,omitempty"`
	Models   []string            `json:"models,omitempty"`
	Efforts  map[string][]string `json:"efforts,omitempty"`
}

func (r *providerRegistry) view(id string) *providerView {
	if r == nil || (id != nativeCodex && id != "workbuddy") {
		return nil
	}
	e := r.entry(id)
	v := &providerView{Revision: e.revision}
	if e.active {
		v.ID = e.provider.ID
		v.Default = e.provider.Default
		if id == nativeCodex {
			var catalog struct {
				Models []struct {
					Slug    string
					Efforts []struct{ Effort string } `json:"supported_reasoning_levels"`
				}
			}
			v.Efforts = map[string][]string{}
			if json.Unmarshal(e.provider.Catalog, &catalog) == nil {
				for _, model := range catalog.Models {
					v.Models = append(v.Models, model.Slug)
					for _, level := range model.Efforts {
						v.Efforts[model.Slug] = append(v.Efforts[model.Slug], level.Effort)
					}
				}
			}
		}
	}
	return v
}

func providerError(reason string) *controlError {
	return &controlError{Reason: reason, Text: both("托管服务商操作未完成，请检查授权、版本、配置和运行状态", "Managed provider operation failed. Check authorization, revision, configuration and runtime state.")}
}

func (s *controlServer) providerControl(connection net.Conn, request controlRequest) (any, *controlError) {
	r := s.c.providers
	if r == nil || subtle.ConstantTimeCompare([]byte(request.Token), []byte(r.token)) != 1 {
		return nil, providerError("unavailable")
	}
	if request.Method == "managedProvider.capabilities" {
		return map[string]any{"version": 1, "harnesses": []string{nativeCodex, "workbuddy"}, "methods": []string{"managedProvider.capabilities", "managedProvider.status", "managedProvider.configure", "managedProvider.activate", "managedProvider.rotate", "managedProvider.deactivate"}}, nil
	}
	var params struct {
		managedProvider
		Expected *int `json:"expectedRevision"`
		Activate bool `json:"activate"`
	}
	if json.Unmarshal(request.Params, &params) != nil || (params.Harness != nativeCodex && params.Harness != "workbuddy") {
		return nil, providerError("invalid")
	}
	id := params.Harness
	r.change.Lock()
	defer r.change.Unlock()
	e := r.entry(id)
	previous := e
	status := func() any {
		state, _, _ := s.manager.status(id)
		return map[string]any{"harness": id, "providerId": e.provider.ID, "catalogVersion": e.provider.Version, "active": e.active, "revision": e.revision, "state": state}
	}
	if request.Method == "managedProvider.status" {
		return status(), nil
	}
	if params.Expected == nil || *params.Expected != e.revision {
		return nil, providerError("conflict")
	}
	restart := e.active
	switch request.Method {
	case "managedProvider.configure":
		e.provider = params.managedProvider
		e.active = params.Activate || e.active
	case "managedProvider.activate":
		e.active = true
	case "managedProvider.rotate":
		e.provider.Credential = params.Credential
	case "managedProvider.deactivate":
		e.active = false
	default:
		return nil, providerError("invalid")
	}
	if !e.provider.valid() || e.provider.Credential == r.token {
		return nil, providerError("invalid")
	}
	restart = restart || e.active
	if restart {
		// 设备先封住新输入再查忙闲；失败或超时一律不切换。
		defer s.ask("provider.release."+id, connection, 5*time.Second)
		answer, ok := s.ask("provider.prepare."+id, connection, activityTimeout)
		if !ok || string(answer) != "true" {
			return nil, providerError("busy")
		}
	}
	e.revision++
	r.mu.Lock()
	r.entries[id] = e
	r.mu.Unlock()
	if restart {
		if _, failure := s.applyHarness(id); failure != nil {
			return nil, providerError("failed")
		}
		if id == nativeCodex && request.Method == "managedProvider.configure" && previous.active {
			state, _, _ := s.manager.status(id)
			if state == stateStartFailed && r.rollbackCodex(previous, e.revision) {
				s.publish()
				return nil, providerError("failed")
			}
		}
		s.publish()
	}
	return status(), nil
}
