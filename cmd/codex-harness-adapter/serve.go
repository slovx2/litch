package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/slovx2/litch/internal/hostplatform"
)

func serve(ctx context.Context, c configuration) error {
	return serveRuntime(ctx, c, false, nil, nil)
}

// 常驻服务管着运行时的时候挂上来的：运行时就绪了要知道，SSH 入口要跟着设置变。
// 单独 serve 一个入口时没有，为 nil，SSH 入口照启动参数来、一直不变。
type runtimeHooks struct {
	running  func()
	selected func(*harnessCLIInfo)
	// SSH 入口现行的设置。
	ssh func() (enabled bool, port int)
	// 设置变了，回头再看一眼 ssh。
	sshWake <-chan struct{}
}

func plainFailure(text bilingual) error {
	return &harnessFailure{kind: stateStartFailed, text: text, err: errors.New(text.String())}
}

// 检查环境，备好起运行时的命令行（还没有起）。version 是 SSH 入口报给桌面端的版本，原生 codex 没有入口，为空。
func prepareRuntime(ctx context.Context, c configuration) (process *exec.Cmd, version string, cli *harnessCLIInfo, err error) {
	if c.native() {
		// 上一次的服务被强杀时留下的 app-server 先收掉，不然新的起不来（native_codex_unix.go）
		reapCodexOrphan(c)
		if c.providers != nil {
			if err := c.configureManagedCodex(); err != nil {
				return nil, "", nil, plainFailure(both("无法写入隔离 Codex 配置或模型目录", "Cannot prepare the isolated Codex configuration or catalog"))
			}
		}
		path, actual, err := inspectCodex(ctx, c)
		if err != nil {
			return nil, "", nil, err
		}
		process, err := codexCommand(c, path)
		if err != nil {
			return nil, "", nil, plainFailure(both("无法读取隔离 Codex 的环境排除规则", "Cannot read the isolated Codex environment exclusions"))
		}
		return process, "", selectedHarnessCLI(c, path, actual), nil
	}
	info, err := inspectRuntime(ctx, c)
	if err != nil {
		return nil, "", nil, err
	}
	process = exec.Command(c.node, c.adapter(), "app-server", "--listen", hostplatform.ListenURL(c.socket()))
	process.Env = c.agentEnvironment()
	c.workBuddyInput(process)
	return process, info.ProtocolVersion + " (codex-harness-adapter-" + c.harness + ")", selectedHarnessCLI(c, info.CLIPath, info.CLIBuild), nil
}

// 看运行时起来没有：连得上它听的那个套接字就算。
func dialRuntime(c configuration) (net.Conn, error) {
	if c.native() {
		return dialCodex(c)
	}
	return hostplatform.Dial(c.socket())
}

// 一个入口分两段：先是运行时（只用本机套接字），然后才是给 Codex 桌面端的 SSH 入口。
// 后一段是可选件，关着或者起不来都不影响前一段。stage 是 start 用来排次序的，单独 serve 时为 nil。
func serveRuntime(ctx context.Context, c configuration, autoInit bool, stage *startStage, hooks *runtimeHooks) (resultErr error) {
	runtimeUp := false
	defer func() {
		if !runtimeUp {
			stage.settle(c.harness, false)
		}
	}()
	if c.harness == "" {
		return errors.New(tr("必须指定 --harness", "--harness is required"))
	}
	if runtime.GOOS != "windows" && len(c.socket()) > 100 {
		return plainFailure(both("状态路径过长，无法创建 Unix socket；请使用较短的 --home", "the state path is too long for a Unix socket; use a shorter --home"))
	}
	if err := os.MkdirAll(c.directory(), 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(c.directory(), "serve.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := hostplatform.Lock(lock); err != nil {
		return plainFailure(both("此 harness 状态目录已有运行进程", "another process is already running on this harness's state directory"))
	}
	defer hostplatform.Unlock(lock)
	process, version, cli, err := prepareRuntime(ctx, c)
	if err != nil {
		return err
	}
	if hooks != nil && hooks.selected != nil {
		hooks.selected(cli)
	}
	if autoInit {
		fmt.Printf(tr("[%s] 检测通过，正在初始化并启动…\n", "[%s] Check passed; initialising and starting…\n"), c.harness)
	}
	// 仅持有状态锁的进程可以清理本入口遗留的 socket。
	if err := hostplatform.RemoveSocket(c.socket()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	defer hostplatform.RemoveSocket(c.socket())
	log, err := openLocalLog(c, "runtime.log")
	if err != nil {
		return err
	}
	defer log.Close()
	// 按本轮起点读取固定的传输错误，避免把上一次启动失败当成本次原因。
	logOffset, _ := log.Seek(0, io.SeekEnd)
	process.Stdout, process.Stderr = log, log
	if c.providers.entry(c.harness).active {
		process.Stdout, process.Stderr = io.Discard, io.Discard
	}
	runtimeFailure := func(kind string, message bilingual, cause error) error {
		message = runtimeFailureText(c, log.Name(), logOffset, message, cause)
		fmt.Fprintf(log, "\n%s: %v\n", message, cause)
		logPath := filepath.Join(c.harnessLogDirectory(), "runtime.log")
		return &harnessFailure{kind: kind, text: message, logPath: logPath,
			err: fmt.Errorf(tr("%s，请重试；若仍失败，请查看日志 %s", "%s. Please retry; if it keeps failing, see the log %s"), message, logPath)}
	}
	startFailure := both("引擎启动失败", "The engine failed to start")
	stopped := both("引擎已停止", "The engine has stopped")
	hostplatform.Prepare(process)
	if err := process.Start(); err != nil {
		return runtimeFailure(stateStartFailed, startFailure, err)
	}
	if c.native() {
		// 记下它的进程号，正常收掉之后再抹掉；抹不掉（本进程被强杀）的，下次起之前按它去收
		recordCodexProcess(c, process.Process.Pid)
		defer func() {
			var failed *runtimeStopFailure
			if !errors.As(resultErr, &failed) {
				forgetCodexProcess(c)
			}
		}()
	}
	cleanup, trackErr := hostplatform.Track(process)
	if trackErr != nil {
		cleanup = func() {}
	}
	closeGroup := sync.OnceFunc(cleanup)
	defer closeGroup()
	done := make(chan struct{})
	var waitErr error
	go func() { waitErr = process.Wait(); c.cleanupWorkBuddyInput(process); close(done) }()
	defer func() {
		if err := stopRuntimeProcess(process, done, closeGroup, trackErr == nil, runtimeStopGrace, log); err != nil {
			failure := fmt.Errorf(tr("未能确认引擎进程 %d 已退出: %w", "could not confirm that engine process %d exited: %w"), process.Process.Pid, err)
			fmt.Fprintln(log, failure)
			resultErr = &runtimeStopFailure{failure}
		}
	}()
	if trackErr != nil {
		return runtimeFailure(stateStartFailed, both("无法管理引擎进程", "Cannot manage the engine process"), trackErr)
	}
	deadline := time.NewTimer(30 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	ready := false
	for !ready {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-done:
			return runtimeFailure(stateStartFailed, startFailure, waitErr)
		case <-deadline.C:
			return runtimeFailure(stateStartFailed, both("引擎启动超时", "The engine timed out while starting"), context.DeadlineExceeded)
		case <-ticker.C:
			connection, err := dialRuntime(c)
			if err == nil {
				_ = connection.Close()
				ready = true
			}
		}
	}
	if c.native() {
		// Windows 上 app-server 听的是 AF_UNIX，要转到命名管道上设备进程才连得上（Unix 上什么都不做）
		stop, err := bridgeCodex(c)
		if err != nil {
			return runtimeFailure(stateStartFailed, startFailure, err)
		}
		defer stop()
	}
	runtimeUp = true
	stage.settle(c.harness, true)
	if hooks != nil {
		hooks.running()
	}
	// 原生 codex 没有 SSH 入口，到这里就只剩等它停。
	if hasSSHEntry(c.harness) {
		// 聚合面排在 SSH 入口前面：等设备进程那一步有了结果（就绪、没起来或跳过）再往下走。
		select {
		case <-ctx.Done():
			return nil
		case <-done:
			return runtimeFailure(stateStopped, stopped, waitErr)
		case <-stage.released():
		}
		// 先收 SSH 入口，再停运行时。
		defer runSSHEntry(ctx, c, version, autoInit, done, log, hooks)()
	}
	select {
	case <-ctx.Done():
		return nil
	case <-done:
		return runtimeFailure(stateStopped, stopped, waitErr)
	}
}

// 停运行时先发 SIGTERM，等它自己收尾（不再接新请求、写完或回滚事务、关库）这么久还没退出才强杀。
// 要比引擎自己的停机时限长（Claude 入口默认 8 秒，见 packages/claude/src/server.mts 的 stopBudgetMs）：
// 强杀落在写库中途会留下热日志，下次启动就得靠回滚收拾。
var runtimeStopGrace = 15 * time.Second

// 未能确认旧运行时已退出时，不能把它和普通崩溃一样自动重试或重启。
type runtimeStopFailure struct{ error }

func (e *runtimeStopFailure) Unwrap() error { return e.error }

func stopRuntimeProcess(process *exec.Cmd, done <-chan struct{}, closeGroup func(), tracked bool, grace time.Duration, log io.Writer) error {
	return stopTrackedProcess(process, done, closeGroup, tracked, grace, func() {
		fmt.Fprintf(log, "\n%s\n", tr(
			fmt.Sprintf("正在强制结束引擎进程（正常停机宽限 %s）", grace),
			fmt.Sprintf("Forcing the engine process to stop (grace period: %s)", grace),
		))
	})
}
