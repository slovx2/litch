package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestDeviceStopRequiresPromisedCleanupResult(t *testing.T) {
	cleanupNotice := func(stopped bool) string {
		return fmt.Sprintf("{\"method\":%q,\"params\":{\"stopped\":%t}}\n", stopCleanupMethod, stopped)
	}
	for _, test := range []struct {
		name, notice string
		pending      bool
		wantError    bool
	}{
		{"新服务确认子进程已退出", cleanupNotice(true), true, false},
		{"新服务无法确认子进程已退出", cleanupNotice(false), true, true},
		{"新服务没发确认就断开", "", true, true},
		{"旧服务只应答停止请求", "", false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			client, server := net.Pipe()
			defer client.Close()
			_ = server.SetDeadline(time.Now().Add(2 * time.Second))
			wantRequest := make(chan bool, 1)
			go func() {
				defer server.Close()
				request, err := bufio.NewReader(server).ReadString('\n')
				wantRequest <- err == nil && strings.Contains(request, "\"reportCleanup\":true")
				// 应答和最终结果可能被同一次读取缓冲。
				ack := fmt.Sprintf("{\"id\":1,\"result\":{\"pid\":2147483647,\"stopping\":true,\"cleanupPending\":%t}}\n", test.pending)
				_, _ = io.WriteString(server, ack+test.notice)
			}()
			reader := bufio.NewReader(client)
			reply, known, err := requestServiceStop(client, reader, false, false)
			if err != nil || !known || !reply.Stopping || !<-wantRequest {
				t.Fatalf("未完成停止握手: %+v %t %v", reply, known, err)
			}
			err = awaitServiceExit(t.Context(), configuration{home: t.TempDir()}, client, reader, reply)
			if (err != nil) != test.wantError || err != nil && !strings.Contains(err.Error(), "未能确认设备和引擎进程已全部退出") {
				t.Fatalf("设备收尾结果处理错误: %v", err)
			}
		})
	}
}
