package main

import (
	"context"
	"errors"
	"os/exec"
	"runtime"
	"time"

	"github.com/slovx2/litch/internal/hostplatform"
)

const processForceStopWait = 5 * time.Second

// done 必须在 Cmd.Wait 返回后关闭。成功发送信号或关闭 Job 不等于已经退出。
func stopTrackedProcess(process *exec.Cmd, done <-chan struct{}, closeGroup func(), tracked bool, grace time.Duration, beforeForce func()) error {
	force := process.Process.Kill
	var terminate func() error
	if runtime.GOOS == "windows" {
		// 关 Job 先收整个进程树；用 Go 持有的子进程句柄兜底，不依赖 taskkill 的权限。
		closeGroup()
	} else if tracked {
		terminate = func() error { return hostplatform.Terminate(process) }
		force = func() error {
			if beforeForce != nil {
				beforeForce()
			}
			return hostplatform.Kill(process)
		}
	}
	if err := reapChildProcess(done, terminate, force, grace, processForceStopWait); err != nil {
		return err
	}
	if process.ProcessState == nil {
		return errors.New(tr("未取得进程的退出状态", "the process exit status is unavailable"))
	}
	return nil
}

func reapChildProcess(done <-chan struct{}, terminate, force func() error, grace, forceWait time.Duration) error {
	var termErr error
	if terminate != nil {
		termErr = terminate()
		if termErr == nil && waitChildProcess(done, grace) {
			return nil
		}
	}
	select {
	case <-done:
		return nil
	default:
	}
	forceErr := force()
	if waitChildProcess(done, forceWait) {
		return nil
	}
	return errors.Join(context.DeadlineExceeded, termErr, forceErr)
}

func waitChildProcess(done <-chan struct{}, wait time.Duration) bool {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-done:
		return true
	case <-timer.C:
		return false
	}
}
