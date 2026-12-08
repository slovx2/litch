package main

const (
	agyDisableAutoUpdateKey      = "harness.agy.disableAutoUpdate"
	agyDisableAutoUpdateVariable = "AGY_CLI_DISABLE_AUTO_UPDATE"
)

func agyAutoUpdateSetting(group string) settingSpec {
	return settingSpec{
		Key: agyDisableAutoUpdateKey, Group: group, Type: settingBoolean, Scope: harnessScope("agy"), Restart: restartHarness,
		Default: false, Title: both("关闭自动更新", "Disable auto-updates"),
		Description: both(
			"重启 Antigravity 运行时后，Litch 启动的 agy CLI 不再自动更新。仍可手动更新。",
			"Stops automatic updates for the agy CLI launched by Litch after the Antigravity runtime restarts. Manual updates still work.",
		),
	}
}
