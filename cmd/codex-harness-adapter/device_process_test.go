package main

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"
)

const testTaskkillFailureEnv = "CHA_TEST_TASKKILL_DENIED"

func TestReapDeviceProcessFallsBackAfterTerminationError(t *testing.T) {
	done := make(chan struct{})
	terminate := func() error { return os.ErrPermission }
	force := func() error {
		close(done)
		return nil
	}
	if err := reapChildProcess(done, terminate, force, time.Second, time.Second); err != nil {
		t.Fatalf("初次终止被拒绝，兜底确认退出后仍报错: %v", err)
	}
}

func TestReapDeviceProcessTimesOutIfNotReaped(t *testing.T) {
	done := make(chan struct{})
	terminate := func() error { return os.ErrPermission }
	for _, forceErr := range []error{nil, os.ErrPermission} {
		err := reapChildProcess(done, terminate, func() error { return forceErr }, time.Millisecond, time.Millisecond)
		if !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, os.ErrPermission) {
			t.Fatalf("即使终止调用返回成功，也得等到进程实际退出: %v", err)
		}
	}
}
