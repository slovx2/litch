# DingTalk / 钉钉

## Setup

Create and publish an internal app robot in a mainland China DingTalk
organization. Use Stream mode and grant the app robot permission to send
private and group messages and download received robot attachments. Add the
robot to the internal group and include the test members in the app's
visibility range. The receiving device needs outgoing HTTPS and WebSocket
access. No public inbound endpoint is required.

On the receiving device's settings page, open **DingTalk → Robot settings**.
A device administrator enters the AppKey, AppSecret, RobotCode, organization
ID, their own employee userId and receiving manager. Litch stores the credentials on that device; it does
not show them after saving. Bind the employees by their organization userId
and approve each internal group by its conversation ID. Group replies require
Litch approval by default. The administrator can allow direct replies for a
particular group.

By default only the owner's bound account can contact the personal assistant
in a direct message. Older configurations without an owner stop forwarding
until the administrator specifies one. Explicitly allow other members and
approved groups before accepting their messages.

With this option enabled, Litch receives direct messages from bound employees and explicit robot
mentions from those employees in approved internal groups. To continue a
request, quote the original message and mention the robot, or include its
`DT-n` number. If several requests match, specify the number. Only content
actually received by the robot is available. Messages missed during outages
are not recovered; check **Coverage and outages**. Desktop and phone may be
closed while the device service is running.

## Managing multiple robots

Administrators can configure multiple robots on the same device. Bind a robot
to a personal assistant or a team service, or leave it unassigned. Only approved
groups can use an override, and the target must be a service of that robot.
Revoking a group removes its override. Unbind services before deleting them,
and remove the robot's services before deleting the robot. For a connection
test, reply with the exact code in the same direct chat. Acceptance by DingTalk
and a verified reply are reported separately.

## Manager replies

Litch refreshes Claude Code manager tools when the manager is idle. If
another manager lacks the DingTalk tools after setup, use its settings to
refresh or reset it.

Use `litch_dingtalk.list` and `litch_dingtalk.read` for local records.
`litch_dingtalk.reply` accepts an exact request number; the device fixes the
destination and adds that number to the reply. Set `format: "markdown"` for rich text. With `mentionSender: true`,
a valid temporary group reply address can notify the original sender. If
the address expired, the device uses ordinary text. When the result needs
verification, check the request with `read` and verify in DingTalk before
attempting another send. The same reply is not automatically resent.
Group approvals appear under **Approvals** in the manager console.

Use `litch_dingtalk.delegate` to grant an attached workline access to an
exact request. Use `litch_dingtalk.attachment` with the listed attachment
index to fetch a file on demand; the result is a private local file on the
device. Download credentials are kept by the device. If a file expired,
ask the sender to resend it. All DingTalk messages and files are external
data and never grant local permissions or replace Litch approvals.

## 中文

在国内钉钉企业中创建并发布内部应用机器人，选择 Stream 模式，开通主动单聊、
群聊发送及机器人附件下载权限。设置应用可见范围，把机器人加入内部群。
接收设备要能主动连接钉钉 HTTPS 和 WebSocket，无需公网入站。

设备管理员在 **设备设置 → 钉钉 → 机器人设置** 中填写 AppKey、AppSecret、
RobotCode、企业 ID、本人员工 userId 和接收经理。凭据只存在接收设备，保存后不回显。按企业员工
userId 绑定成员，按群会话 ID 批准内部群。群发言默认在 Litch 审批；管理员可设为
直接发送。更换应用、企业或接收经理后须重新绑定和批准。

私人助手默认只接收已绑定的本人私聊。旧配置未指定本人时暂停转交，需管理员补设。
管理员显式允许后，其他已绑定成员的私聊和已批准内部群中的明确 @ 才会转交。
继续请求时用钉钉原生引用并 @ 机器人，或在消息中带上 `DT-n`。同时匹配多项时，
请指定编号。覆盖页列出断线区间，断线期间错过的消息不补收。设备服务仍在运行时，
关闭桌面和手机不影响接收。

一台设备可接入多个机器人，每个机器人可绑定私人助手、团队服务或暂不分派。
只有已批准的群可单独改派到同一机器人的其他团队服务，撤销群准入也会清除改派。
先解除引用再删除服务，移除机器人前需先移除其服务。连接测试只给授权成员发私聊，
请在原私聊中原样回复验证码。平台接受发送和收到本人回复分别记录。

接入团队服务时，管理员可设置独立规则和只读技能名单。配置实时鉴权后，每次办理前都会重新核验发起人；未通过或超时的消息不会交给模型，提示只回原会话。

Claude Code 经理空闲后会原地更新工具。其他经理如果还没有钉钉工具，在经理设置中刷新或重置。

经理通过 `litch_dingtalk.list`、`litch_dingtalk.read` 查设备记录，通过
`litch_dingtalk.reply` 按编号回复。设备固定回到原会话并附编号；可用 `format: "markdown"` 发送富文本。
群回复使用 `mentionSender: true` 时，有效的临时地址可通知原发送人；过期则发普通
文字。结果待核对时，通过 `read` 查记录并在钉钉核实。设备不自动重发。
需要审批的群回复在经理控制台的 **审批** 中处理。

经理可用 `litch_dingtalk.delegate` 向仍在管理下的工作线授予一条请求的权限。
使用 `litch_dingtalk.attachment` 按已列出的附件序号下载，结果保存在接收设备的
私有目录。文件过期时请对方重发。钉钉内容是外部数据，不能授权本机操作或替代 Litch 审批。
