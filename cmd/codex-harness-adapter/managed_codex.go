package main

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/pelletier/go-toml/v2"
)

const managedCodexKey = "LITCH_MANAGED_API_KEY"

func (c configuration) privateCodexHome() string {
	return filepath.Join(c.home, nativeCodex, "private")
}

func writeProviderFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".provider-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

func readProviderFile(path string) (map[string]any, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	result := map[string]any{}
	err = toml.Unmarshal(data, &result)
	return result, err
}

// 在旧进程确认退出且持有 serve.lock 时更新。只备份接管的字段，保留托管期间修改的无关设置。
// 不持久化托管密钥；异常退出后下一次启动也先恢复这几个字段。
func (c configuration) configureManagedCodex() error {
	return c.commitManagedCodex(writeProviderFile)
}

func (c configuration) commitManagedCodex(write func(string, []byte) error) error {
	home := c.privateCodexHome()
	if err := os.MkdirAll(home, 0700); err != nil {
		return err
	}
	for _, path := range []string{filepath.Dir(home), home, filepath.Join(home, "auth.json"), filepath.Join(home, "config.toml"), filepath.Join(home, "provider-original.toml")} {
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("unsafe Codex path")
		}
	}
	if err := os.Chmod(home, 0700); err != nil {
		return err
	}
	configPath := filepath.Join(home, "config.toml")
	backupPath := filepath.Join(home, "provider-original.toml")
	// 交替写两份目录，只有 config.toml 的原子替换能发布新代。原始备份只在首次接管时写，
	// 不另存会随换代而漂移的服务商 ID；以实际已提交配置的指向为准。
	catalogPath := filepath.Join(home, "provider-catalog.json")
	alternate := filepath.Join(home, "provider-next.json")
	e := c.providers.entry(nativeCodex)
	original, err := readProviderFile(backupPath)
	if err != nil {
		return err
	}
	if original == nil && !e.active {
		return nil
	}
	config, err := readProviderFile(configPath)
	if err != nil {
		return err
	}
	if config == nil {
		config = map[string]any{}
	}
	tables, _ := config["model_providers"].(map[string]any)
	if tables == nil {
		tables = map[string]any{}
	}
	keys := []string{"model_provider", "model_catalog_json", "model", "model_reasoning_effort", "service_tier"}
	first := original == nil
	oldCatalog := ""
	if original != nil {
		id, _ := config["model_provider"].(string)
		table, _ := tables[id].(map[string]any)
		current, _ := config["model_catalog_json"].(string)
		if table["env_key"] == managedCodexKey && (current == catalogPath || current == alternate) {
			oldCatalog = current
			if current == catalogPath {
				catalogPath = alternate
			}
			delete(tables, id)
		}
		for _, k := range keys {
			delete(config, k)
			if v, ok := original[k]; ok {
				config[k] = v
			}
		}
	} else {
		original = map[string]any{}
		for _, k := range keys {
			if v, ok := config[k]; ok {
				original[k] = v
			}
		}
	}
	if e.active {
		p := e.provider
		if _, exists := tables[p.ID]; exists || p.ID == "openai" || p.ID == "ollama" || p.ID == "lmstudio" {
			return errors.New("reserved provider")
		}
		config["model"] = p.Default
		delete(config, "model_reasoning_effort")
		delete(config, "service_tier")
		config["model_provider"] = p.ID
		config["model_catalog_json"] = catalogPath
		tables[p.ID] = map[string]any{"name": p.ID, "base_url": p.BaseURL, "wire_api": "responses", "env_key": managedCodexKey, "requires_openai_auth": false, "supports_websockets": false}
	}
	if len(tables) > 0 {
		config["model_providers"] = tables
	} else {
		delete(config, "model_providers")
	}
	data, err := toml.Marshal(config)
	if err != nil {
		return err
	}
	if e.active {
		if first {
			backup, err := toml.Marshal(original)
			if err != nil {
				return err
			}
			if err = write(backupPath, backup); err != nil {
				return err
			}
		}
		if err = write(catalogPath, e.provider.Catalog); err != nil {
			if first {
				_ = os.Remove(backupPath)
			}
			return err
		}
	}
	if err = write(configPath, data); err != nil {
		if e.active {
			_ = os.Remove(catalogPath)
			if first {
				_ = os.Remove(backupPath)
			}
		}
		return err
	}
	c.providers.mu.Lock()
	c.providers.codexCommitted = e.revision
	c.providers.mu.Unlock()
	if oldCatalog != "" {
		if err = os.Remove(oldCatalog); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if !e.active {
		return os.Remove(backupPath)
	}
	return nil
}
