package main

import (
	"context"
	"crypto/sha256"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// 候选按发现顺序保留；同版本不换位，PATH 顺序优先于固定目录与 npm 全局目录。
type harnessCLICandidate struct {
	Path     string `json:"path"`
	Version  string `json:"version"`
	Selected bool   `json:"selected"`
}

const (
	// 脚本、shim、JS 包装入口通常只有几十字节到几 KB；在此上限内附加内容摘要，
	// 避免同 tick 原地等长覆写或保留 mtime 解包命中旧缓存，同时不读取数百 MB 的原生二进制。
	cliVersionDigestLimit = 64 << 10
	// 未做内容摘要的大文件在 mtime 接近当前时间时，下一次写入可能落入同一文件系统时间戳粒度
	// （如 Linux 粗粒度时钟 4ms、Windows ~15.6ms、FAT/HFS+ 1~2s），窗口内不把 (size, mtime) 当作稳定命中。
	cliVersionRacyWindow = 2 * time.Second
)

type cliVersionKey struct {
	path     string
	size     int64
	modified int64
	hashed   bool
	digest   [sha256.Size]byte
}

type cliVersionResult struct {
	ready   chan struct{}
	file    os.FileInfo
	version string
	retryAt time.Time
}

var cliVersions = struct {
	sync.Mutex
	values map[cliVersionKey]*cliVersionResult
}{values: map[cliVersionKey]*cliVersionResult{}}

func cliFileSnapshot(real string) (cliVersionKey, os.FileInfo, bool, bool) {
	now := time.Now()
	var (
		file   os.FileInfo
		hashed bool
		digest [sha256.Size]byte
	)
	if handle, err := os.Open(real); err == nil {
		defer handle.Close()
		info, err := handle.Stat()
		if err != nil {
			return cliVersionKey{}, nil, false, false
		}
		file = info
		if info.Mode().IsRegular() && info.Size() <= cliVersionDigestLimit {
			if data, err := io.ReadAll(io.LimitReader(handle, cliVersionDigestLimit+1)); err == nil && int64(len(data)) == info.Size() && int64(len(data)) <= cliVersionDigestLimit {
				digest = sha256.Sum256(data)
				hashed = true
			}
		}
	} else {
		info, err := os.Stat(real)
		if err != nil {
			return cliVersionKey{}, nil, false, false
		}
		// Windows 上 os.Stat 惰性加载文件 ID；提前触发一次，避免后续在持锁或文件已被替换后才打开。
		_ = os.SameFile(info, info)
		file = info
	}
	key := cliVersionKey{
		path:     real,
		size:     file.Size(),
		modified: file.ModTime().UnixNano(),
		hashed:   hashed,
		digest:   digest,
	}
	delta := now.Sub(file.ModTime())
	racy := !hashed && delta >= -cliVersionRacyWindow && delta <= cliVersionRacyWindow
	return key, file, racy, true
}

// 每次 stat 跟随符号链接，既能识别替换链接，也能识别原地升级。短暂失败不随每个连接重复探测。
func cachedCLIVersion(ctx context.Context, path string, env []string) string {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return ""
	}
	key, file, racy, ok := cliFileSnapshot(real)
	if !ok {
		return ""
	}
	if racy {
		cliVersions.Lock()
		for previous := range cliVersions.values {
			if previous.path == real {
				delete(cliVersions.values, previous)
			}
		}
		cliVersions.Unlock()
		return probeVersion(ctx, path, env)
	}
	cliVersions.Lock()
	if cached, found := cliVersions.values[key]; found {
		if os.SameFile(cached.file, file) && (cached.retryAt.IsZero() || time.Now().Before(cached.retryAt)) {
			cliVersions.Unlock()
			select {
			case <-cached.ready:
				return cached.version
			case <-ctx.Done():
				return ""
			}
		}
	}
	cached := &cliVersionResult{ready: make(chan struct{}), file: file}
	for previous := range cliVersions.values {
		if previous.path == real {
			delete(cliVersions.values, previous)
		}
	}
	cliVersions.values[key] = cached
	cliVersions.Unlock()
	version := probeVersion(ctx, path, env)
	cliVersions.Lock()
	cached.version = version
	if version == "" {
		cached.retryAt = time.Now().Add(15 * time.Second)
	}
	close(cached.ready)
	cliVersions.Unlock()
	return cached.version
}

func configuredCLIPath(configured string, env []string) string {
	if !strings.ContainsAny(configured, `/\`) {
		return hostCLIExecutable(lookPath(envPath(env), configured))
	}
	return hostCLIExecutable(lookPath(filepath.Dir(configured), filepath.Base(configured)))
}

// Go 为受管引擎作唯一选择，再把绝对路径交给引擎。显式指定不参与择优，但仍列出其他安装供诊断。
func harnessCLICandidates(id, configured string, env []string) []harnessCLICandidate {
	spec := specOf(id)
	names := append([]string{}, spec.commands...)
	if spec.install != nil {
		names = append(names, spec.install.commands...)
	}
	candidates := []harnessCLICandidate{}
	add := func(path string) {
		if path == "" {
			return
		}
		absolute, err := filepath.Abs(hostCLIExecutable(path))
		if err != nil {
			return
		}
		for _, candidate := range candidates {
			if sameFile(candidate.Path, absolute) {
				return
			}
		}
		candidates = append(candidates, harnessCLICandidate{Path: absolute, Version: ""})
	}
	for _, directory := range filepath.SplitList(envPath(env)) {
		if directory == "" {
			continue
		}
		for _, name := range names {
			variants := []string{name}
			if installGOOS == "windows" {
				variants = []string{name + ".exe", name + ".cmd", name}
			}
			for _, variant := range variants {
				add(executableOnPath(directory, []string{variant}))
			}
		}
	}
	for _, path := range cliFallbackPaths(spec, env) {
		add(lookPath(filepath.Dir(path), filepath.Base(path)))
	}
	if spec.install != nil && spec.install.npmPackage != "" {
		add(npmGlobalCLI(context.Background(), spec.install, lookPath(envPath(env), "npm"), env))
	}
	configured = strings.TrimSpace(configured)
	explicit := ""
	if configured != "" {
		explicit = configuredCLIPath(configured, env)
		add(explicit)
	}
	var probes sync.WaitGroup
	for index := range candidates {
		probes.Add(1)
		go func() {
			defer probes.Done()
			path := candidates[index].Path
			if id == "workbuddy" {
				path = workbuddyVersionCLI(path)
			}
			candidates[index].Version = cachedCLIVersion(context.Background(), path, env)
		}()
	}
	probes.Wait()
	best := -1
	for index, candidate := range candidates {
		if configured != "" {
			if explicit != "" && sameFile(candidate.Path, explicit) {
				best = index
				break
			}
			continue
		}
		if best < 0 {
			best = index
			continue
		}
		previous := candidates[best].Version
		order, _ := compareVersions(candidate.Version, previous)
		if candidate.Version != "" && (previous == "" || order > 0) {
			best = index
		}
	}
	if best >= 0 {
		candidates[best].Selected = true
	}
	return candidates
}

// 官方 CLI 的固定安装目录。Windows 的 agy 跟随 LOCALAPPDATA，不猜测桌面应用入口。
func cliFallbackPaths(spec harnessSpec, env []string) []string {
	home := envHome(env)
	if spec.id == "agy" && installGOOS == "windows" {
		local := envValue(env, "LOCALAPPDATA", "LocalAppData")
		if local == "" && home != "" {
			local = filepath.Join(home, "AppData", "Local")
		}
		if local == "" {
			return nil
		}
		return []string{filepath.Join(local, "agy", "bin", "agy")}
	}
	paths := []string{}
	if spec.id == "workbuddy" {
		switch installGOOS {
		case "darwin":
			paths = append(paths, "/opt/homebrew/bin/codebuddy-acp-server", "/usr/local/bin/codebuddy-acp-server")
		case "windows":
			if roaming := envValue(env, "APPDATA", "AppData"); roaming != "" {
				paths = append(paths, filepath.Join(roaming, "npm", "codebuddy-acp-server"))
			}
		}
	}
	if home != "" {
		for _, fallback := range spec.fallbacks {
			paths = append(paths, filepath.Join(home, fallback))
		}
	}
	return paths
}

func newerCLINote(id, path, version string, env []string) bilingual {
	notes := []string{}
	for _, candidate := range harnessCLICandidates(id, path, env) {
		if order, valid := compareVersions(candidate.Version, version); valid && order > 0 {
			if id == "workbuddy" {
				notes = append(notes, candidate.Version)
			} else {
				notes = append(notes, candidate.Version+" · "+candidate.Path)
			}
		}
	}
	if len(notes) == 0 {
		return both("", "")
	}
	return both("；其他位置有更新版本：%s；请修改命令行路径设置", "; newer copies: %s; change the CLI path setting").with(strings.Join(notes, ", "))
}

// ACP 入口的 --version 是内置协议服务的独立版本，安装与升级用同目录的主命令版本。
func workbuddyVersionCLI(server string) string {
	if server == "" {
		return ""
	}
	return lookPath(filepath.Dir(server), "codebuddy")
}
