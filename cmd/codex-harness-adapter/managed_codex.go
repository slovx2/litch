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
	catalogPath := filepath.Join(home, "provider-catalog.json")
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
	if original != nil {
		if id, ok := original["managed_id"].(string); ok {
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
		original["managed_id"] = p.ID
		data, err := toml.Marshal(original)
		if err != nil {
			return err
		}
		if err = writeProviderFile(backupPath, data); err != nil {
			return err
		}
		if err = writeProviderFile(catalogPath, p.Catalog); err != nil {
			return err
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
	if err = writeProviderFile(configPath, data); err != nil {
		return err
	}
	if !e.active {
		if err = os.Remove(catalogPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return os.Remove(backupPath)
	}
	return nil
}
