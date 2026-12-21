# 飞书机器人管理 RPC

在受操作系统 ACL 保护的本机管理通道上连接设备，先在 initialize 的 `capabilities.litchExtensions` 中声明 `harness` 和 `litchFeishu`，确认 `litch/feishu/app/list` 返回 `admin: true`。以下方法前缀均为 `litch/feishu/`，**读写都要求设备管理员**。未声明扩展返回 `extensionRequired`，非管理员返回 `deviceAdminRequired`，形状错误返回 JSON-RPC -32602。类型及校验器由 `@litch/protocol` 的 `FEISHU_METHOD`、`FeishuRequests` 和 `isFeishuMethodParams` 导出。

直连 WSS 仍为非管理员。现有 EdDSA 短令牌校验签名、时效、重放和设备受众，但通用 role 未定义设备所有权。未来如支持远程管理，需由受信签发方根据当前设备归属签发专用的 device_owner 声明和飞书管理 scope，绑定签发方、租户、主体与本机 device_id，排除共享、成员和授权访问；权限仅限飞书管理。当前不能靠提交 role 或 scope 获得管理权限。

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| route/get | appId | {route} |
| route/set | appId, expectedRevision, target | {route} |
| route/group/set | appId, expectedRevision, chatId, serviceId（null 清除） | {route} |
| service/list | appId | {services} |
| service/register | appId, service | {service} |
| service/update | appId, expectedRevision, service（完整替换） | {service} |
| service/remove | appId, expectedRevision, serviceId | {} |
| test/send | appId, operationId, openId | {receipt} |
| test/get | appId, operationId | {receipt} |

## 路由

`route = {appId, revision, target}`。路由与应用共用 revision；并发写冲突返回 `feishu_revision_conflict`，重新读取后再决定。route/set **替换**整个目标及群覆盖，传 null 解绑。

- 私人助手：`{"targetKind":"manager","managerId":"m1","ownerPrincipalId":"ou_alice"}`。本人必须完成 binding/approve 配对。省略本人且不对外开放时无人可唤醒。只有显式传布尔值 `allowOthersConfirmed: true` 才允许其他已绑定用户或已接入群按叫醒名单触发；否则拒绝所有群消息和非本人私聊，审计码 `IM_MANAGER_OTHERS_UNCONFIRMED`。
- 受限服务：`{"targetKind":"restricted_service","defaultServiceId":"orders"}`。只能引用本应用注册的服务。先 chat/access，再按群调用 route/group/set。读取时 target 另含可选的 `groupRouteOverrides: {chatId: serviceId}`，写入不能绕过群准入直接传映射。清除覆盖后按默认服务处理。失联、停用或未授权时不改派。
- app/update 省略 managerId 或回传同值（含受限模式的 null）保留路由。传不同的非空 managerId 切换为旧经理绑定，清掉服务覆盖和风险确认；旧绑定没有指定本人，须再用 route/set 指定本人或明确对外开放；不从创建者、配对或审批身份推断。经理模式改为 null 解除绑定。app/get 和 app/list 不返回内部绑定。

## 服务

先调用 service/register，例如：

```json
{
  "appId": "cli_0123456789abcdef",
  "service": {
    "serviceId": "orders",
    "harness": "codex",
    "cwd": "/srv/orders",
    "enabled": true,
    "memberOpenIds": ["ou_alice"],
    "permission": ":read-only",
    "allowedTools": ["read_message", "reply"]
  }
}
```

serviceId 全设备唯一。cwd 必须是已存在的规范绝对目录，不能是根目录或符号链接。只允许本应用的成员 open_id；空数组拒绝全部。可选 model、effort、permission（默认 :read-only，最高 :workspace）；目标引擎必须支持所选权限，实际文件系统沙箱由引擎执行。allowedTools 默认空，只接受上例的两种动作；reply 限原对话，审批群不能直发。可选 allowedApps、allowedDomains 写入回合策略，默认空；不授予桌面、浏览器、Computer Use、其他会话和全局飞书工具。

返回服务比输入多 appId、revision；更新/删除传**服务本身**的 revision。更新时移除返回的这两个字段再提交完整 service。更改配置后新消息使用新会话。删除前先解除全部引用，否则返回 `feishu_service_in_use`；删除应用同时注销所属服务。服务、路由和覆盖随设备数据库重启恢复。

## 收发验证

先用 app/check 检查能力、app/get 查连接，再向已绑定用户（受限模式为默认服务成员）执行 test/send：

```json
{"appId":"cli_0123456789abcdef","operationId":"probe_20261221_01","openId":"ou_alice"}
```

仅发固定测试私信。operationId 为 8–40 位字母、数字、下划线或连字符；同一应用重试沿用原 ID，不能换收件人。返回 `receipt = {appId, operationId, openId, messageId, sentAt}` 证明飞书接受发送，不代表已读。请接收人**引用回复**原消息，再用同一 appId 和 operationId 调 test/get；出现 `reply: {messageId, receivedAt}` 才是回信确认。时间均为 UTC 秒。收件人未授权返回 feishu_test_user_not_authorized，无记录返回 feishu_test_not_found；平台失败返回 -32000 和分类错误（如 feishu_not_found_230002）。没有任意目标、任意正文的管理发送接口。
