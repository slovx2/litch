package main

import (
	"context"
	"os/exec"
	"strings"
	"time"
)

// agy ACP 原生 shell 没有受管的远端身份。只在这条路径放宽本地 Git，
// GitHub 凭据路由仍使用 localGitCommand 的原有白名单。
func agyLocalGitCommand(args []string, builtin func(string) bool) bool {
	for _, arg := range args {
		if gitRemoteArgument(arg, false) {
			return false
		}
	}
	for len(args) != 0 {
		arg := args[0]
		args = args[1:]
		switch {
		case arg == "-C":
			if len(args) == 0 {
				return false
			}
			args = args[1:]
		case arg == "-c":
			if len(args) == 0 || !agyGitConfig(args[0]) {
				return false
			}
			args = args[1:]
		case strings.HasPrefix(arg, "-c"):
			if !agyGitConfig(arg[2:]) {
				return false
			}
		case strings.HasPrefix(arg, "-C"), strings.HasPrefix(arg, "--git-dir="),
			strings.HasPrefix(arg, "--work-tree="), strings.HasPrefix(arg, "--namespace="):
			continue
		default:
			switch arg {
			case "--bare", "--no-pager", "--paginate", "-p", "-P", "--no-replace-objects",
				"--no-optional-locks", "--no-lazy-fetch", "--literal-pathspecs", "--glob-pathspecs",
				"--noglob-pathspecs", "--icase-pathspecs", "--no-advice":
				continue
			case "--version", "-v", "--help", "-h", "--exec-path", "--html-path", "--man-path", "--info-path":
				return true
			case "--list-cmds=builtins":
				// 仅放行编译期只读内建清单（gitBuiltin 自身也使用该查询），不放行 alias/others 等扩展清单。
				return len(args) == 0
			}
			return agyGitSubcommand(arg, args, builtin)
		}
	}
	return true
}

// 环境注入（--config-env）、别名、include 以及可启动 helper、编辑器等程序的 -c 项不接收。
// 保留提交身份和常用的本地显示设置。Git 仍读取宿主/仓库原有配置。
func agyGitConfig(arg string) bool {
	key, value, _ := strings.Cut(arg, "=")
	switch strings.ToLower(key) {
	case "user.name", "user.email", "user.useconfigonly", "safe.directory", "core.quotepath",
		"core.filemode", "core.ignorecase", "core.autocrlf", "core.eol", "core.longpaths":
		return true
	case "commit.gpgsign", "tag.gpgsign", "log.showsignature":
		switch strings.ToLower(value) {
		case "no", "off", "false", "0":
			return true
		}
	}
	return strings.HasPrefix(strings.ToLower(key), "color.") || strings.HasPrefix(strings.ToLower(key), "advice.")
}

func agyGitSubcommand(command string, args []string, builtin func(string) bool) bool {
	for _, prefix := range []string{"credential-", "remote-", "http-", "upload-archive--"} {
		if strings.HasPrefix(command, prefix) {
			return false
		}
	}
	switch command {
	case "fetch", "fetch-pack", "backfill", "pull", "push", "send-pack", "clone", "ls-remote",
		"daemon", "upload-pack", "upload-archive", "receive-pack", "submodule--helper", "credential":
		return false
	case "archive":
		if hasAgyGitLongOption(args, "--remote") { // archive --remote 也接受已配置的远端名。
			return false
		}
	case "rebase", "difftool":
		option := "--exec"
		if command == "difftool" {
			option = "--extcmd"
		}
		if hasAgyGitLongOption(args, option) {
			return false
		}
		for _, arg := range args {
			if arg == "--" {
				break
			}
			if strings.HasPrefix(arg, "-x") {
				return false
			}
		}
	case "bisect":
		if len(args) > 0 && args[0] == "run" {
			return false
		}
	case "maintenance":
		if len(args) > 0 && (args[0] == "start" || args[0] == "register") {
			return false // 不把可能拉取远端的任务注册到宿主调度器。
		}
	case "remote":
		for len(args) != 0 && (args[0] == "-v" || args[0] == "--verbose" || args[0] == "--") {
			args = args[1:]
		}
		if len(args) != 0 {
			if strings.HasPrefix(args[0], "-") {
				return false // 未解析的全局选项可能盖住实际 remote 子命令。
			}
			switch args[0] {
			case "show", "prune", "update":
				return false
			case "add", "set-url":
				adding := args[0] == "add"
				if adding && hasAgyGitLongOption(args[1:], "--fetch") {
					return false
				}
				for _, arg := range args[1:] {
					if gitRemoteArgument(arg, true) ||
						(adding && strings.HasPrefix(arg, "-") && !strings.HasPrefix(arg, "--") && strings.Contains(arg, "f")) {
						return false
					}
				}
			}
		}
	case "submodule":
		// 此命令在部分 Git 版本仍是随 Git 分发的脚本；只放行已知不会拉取或运行用户命令的子命令。
		for len(args) != 0 && (args[0] == "-q" || args[0] == "--quiet" || args[0] == "--cached") {
			args = args[1:]
		}
		if len(args) == 0 {
			return true
		}
		switch args[0] {
		case "status", "summary", "init", "deinit", "sync", "absorbgitdirs":
			return true
		}
		return false
	}
	// 未知命令可以是配置别名或 PATH 上的可执行程序；只让实际 Git 内建命令走默认放行。
	return command != "" && !strings.HasPrefix(command, "-") && builtin(command)
}

func hasAgyGitLongOption(args []string, option string) bool {
	for _, arg := range args {
		if arg == "--" {
			return false
		}
		name, _, _ := strings.Cut(arg, "=")
		if strings.HasPrefix(name, "--") && strings.HasPrefix(option, name) {
			return true // Git 支持长选项缩写。
		}
	}
	return false
}

func gitRemoteArgument(arg string, urlPosition bool) bool {
	if strings.HasPrefix(arg, "-") {
		_, arg, _ = strings.Cut(arg, "=")
	}
	host, path, ok := strings.Cut(arg, ":")
	if !ok || host == "" || strings.ContainsAny(host, " /\\\t\r\n") {
		return false
	}
	// 没有用户名的 host:path 与本地 rev:path 无法从字面区分；只在远端地址的位置把它当作 SCP。
	if urlPosition {
		return !(len(host) == 1 && (strings.HasPrefix(path, "/") || strings.HasPrefix(path, "\\")))
	}
	return strings.HasPrefix(path, "//") || strings.HasPrefix(path, ":") ||
		(strings.Contains(host, "@") && !strings.Contains(host, "@{")) || strings.HasPrefix(host, "[")
}

func agyLocalGitEnvironment(env []string) []string {
	result := make([]string, 0, len(env)+2)
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(key) {
		case "GIT_ALLOW_PROTOCOL", "GIT_NO_LAZY_FETCH", "GIT_EXEC_PATH", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT":
			continue
		}
		result = append(result, entry)
	}
	// 禁用所有 Git 传输，尤其避免 partial clone 读对象时偷偷 fetch。不是宿主 shell 沙箱。
	return append(result, "GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1")
}

func gitBuiltin(ctx context.Context, binary string, env []string, name string) bool {
	if binary == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "--list-cmds=builtins")
	cmd.Env = env
	out, err := cmd.Output()
	if err != nil {
		return false
	}
	for _, builtin := range strings.Fields(string(out)) {
		if builtin == name {
			return true
		}
	}
	return false
}
