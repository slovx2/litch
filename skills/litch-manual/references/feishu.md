# 飞书

设备可以接一个或多个飞书自建应用（机器人），每个应用分配给一位经理。设备用飞书官方 SDK 的长连接收事件，不需要公网地址或开放端口；只支持国内飞书，不支持 Lark。

## 添加应用

桌面：设备详情的“飞书”一行进入，点“添加应用”。手机：设备详情的“飞书”同样可以添加（只有创建向导）。

- **创建向导**（推荐）：填机器人名，Litch 打开飞书的创建页，在飞书里选企业、头像和可用范围后提交。设备自动检测完成，拿到 App ID 和 App Secret 后保存并连上。创建页会带上 Litch 需要的权限（含用户身份的权限）、事件和回调清单；建好后设备自动做一次能力检查，飞书没开全的会自动补申请并提交新版本。向导最多等 10 分钟；设备重启后进行中的向导作废，重新开始即可。
- **手动填写**（只在桌面）：已有自建应用时填 App ID（`cli_` 开头）和 App Secret。保存前设备会换一次令牌、读机器人信息来核对。应用要开机器人能力，事件和回调的订阅方式选“长连接”。

App Secret 只保存在设备的私有目录里（只有设备账号能读），界面和命令都不会显示；能换不能看。

**同一个应用不能同时被两处长连接接收**：飞书会把事件随机推给其中一处。把已有应用接进 Litch 之前，先停掉别的程序对它的长连接。

## 应用详情

- **经理**：选同一台设备上的经理。一个应用只分给一位经理，一位经理也只绑一个应用；要接多位经理就建多个应用。
- **连接状态**：已连接、连接中、重连中、连接失败（带原因）、已停用。断线后 SDK 自动重连；设备另有看门狗，长时间连不上会重建连接。App Secret 在飞书侧被重置或应用被停用时显示“凭据被拒”，不会自动重试，在桌面“更换 App Secret”后恢复。
- **能力检查**：读应用在线版本的权限、事件和回调，列出和 Litch 清单相比缺的项。需要应用有“应用自管理”权限（`application:application:self_manage`）。
- **补申请**：只追加清单里缺的项（不删你自己加的），然后提交一个新版本。需要企业管理员审核的，显示“待企业管理员审核”，审核通过后再点一次检查。补申请需要 `application:application:patch` 权限。只有创建向导刚建好的应用会自动补申请一次，其余情况都由你点。
- **停用**：断开飞书，配置和凭据保留。**移除**：断开并删除设备上保存的 App Secret，不可撤销。

## 群

机器人被拉进群后，群只出现在应用详情的“群”列表里，标“未接入”：设备不收、不记、不回这个群的任何消息，也不会提醒或自动退群。要让经理在群里工作，必须在 Litch 里明确接入。

- **接入**：在群列表里点群，选发言模式（必选，不设默认）、叫醒名单和保留天数。
  - **自由发言**：经理在群里发言不经审批。**审批发言**：每条发言都先给审批人批，批准后原样发出。审批多久过期按群设，默认 24 小时。
  - **叫醒名单**：只有名单里的人 @ 机器人或回复机器人的消息才会叫醒经理。名单从群成员里选；“包括已绑定用户”默认打开，私聊绑定过的人在所有接入群里都能叫醒经理。
  - **外部群**（群里有组织外的人）在列表上标出，接入时预选审批发言，还要再确认一次。
  - 保留天数是这个群的消息记录留多久，默认 90 天。
- **改设置**：群设置里可以改发言模式、叫醒名单、保留天数和审批过期时间。
- **取消接入**：确认框默认同时删除这个群的记录，不可撤销；不勾就按保留期清理，群上标“未接入（有记录）”。
- 机器人被移出已接入的群时，接入设置保留，群上标“机器人已不在群里”，停收停发；再被拉回来时自动恢复，不用重新接入。群解散后停收停发。

## 私聊绑定

经理只和已绑定的人私聊。没绑定的人私聊机器人时，设备只回一条配对码（`XXXX-XXXX`，1 小时内有效），消息本身不保存、不交给经理。

- **确认**：对方把配对码告诉你，你在应用详情的“私聊绑定”里填码、核对是谁（名字、open_id），确认后绑定，设备给对方回一句“已绑定”。只有设备管理员连接能确认。
- 同一个人一小时内再发消息不换码，10 分钟内不重复回；一个应用同时最多 20 个待确认的配对，超了不回。应用列表上显示待确认配对数。
- **审批人**：已绑定的人可以标成审批人，第一个绑定的人默认是。审批人在飞书私聊里收审批卡片，可以直接点“批准”“拒绝”。
- **撤销**：撤销后对方私聊和没绑定一样，会重新收到配对码；已有的私聊记录按保留天数清理（每人可改，默认 90 天）。
- 用创建向导建的应用会标出创建者，创建者也要走配对。

## 记录与历史

- 设备只记录已接入群里的消息（所有人的，不只是 @ 机器人的）和已绑定的人的私聊，存在设备上，按群或绑定的保留天数清理。未接入的群、没绑定的人的私聊在入口直接丢弃。
- **接入时**自动补最近 7 天的消息，最多 1000 条，超过时只留最新的。补的进度和结果在群设置里能看到。
- **补更早的消息**：群设置里选起止日期手动补，单次最多 1000 条。机器人进群之前的消息能不能读到，取决于群设置“新成员可查看历史消息”，可能补不全。
- 每次长连接连上（含断线重连），设备补断线期间的消息（含已绑定的人的私聊），群设置里能看到最近一次补到多少条、有没有补全。
- 撤回的消息本地换成“[已撤回]”，正文删掉。在飞书上编辑过的消息，补历史时按最新版更新。
- 合并转发、卡片、群名片、个人名片会再向飞书读一次，补全内容。图片、文件只记名字和标识，经理用到时再下载到设备的私有目录，同一附件只下一次。

## 收件箱与叫醒

- 已绑定的人私聊机器人，每一条都进经理的飞书收件箱。
- 已接入群里，叫醒名单里的人 @ 机器人（按 @ 的对象判断，正文里写“@名字”不算）或回复机器人发的消息，这条消息进分配到的经理的飞书收件箱。不在名单里的人 @ 机器人，消息照常记录，不叫醒、不回复。
- 收件箱按经理攒一批再送：第一条到后，等到最后一条之后 20 秒、或第一条之后 60 秒（先到者为准），合成一组送进经理的新回合。经理仅有后台命令在等待时照常投递。前台回合、待答请求、用户停止、重置或后台结果正在接续时，先留在收件箱，等经理恢复接收后再送。
- 每个应用每 15 分钟最多自动叫醒 10 次，超了顺延到下一个窗口，收件箱标“限额中”。
- 对真正进收件箱的消息，机器人立即加上表情回应，默认是“敲键盘”，无需等攒批或唤醒限额。每个飞书应用可在应用设置的“收到消息时的表情”里改成稍等、在办、收到、OK、点赞，或选“不加表情”；桌面和手机都能改，改后对新收到的消息生效。经理标为已处理后，机器人移除自己加的表情。表情不走发言审批；缺少表情权限时跳过，可在应用的能力检查里补申请。
- 自由发言的群和已绑定私聊，经理先在原会话简短回应，让对方知道已收到，完成后再回结果。审批发言的群，用表情表示已收到；结果仍按原规则审批。

Feishu inbox batches start a new turn when the manager is idle, even if a background command is still running. They stay queued during an active turn, a pending request, a user stop, a reset, or a background result waiting to resume the manager.

For messages that enter the inbox, the bot adds a reaction immediately, even while delivery is batching or rate limited. The default is Typing. Each Feishu app can switch to One second, On it, Got it, OK or Thumbs up, or to No reaction, under **Acknowledgment reaction** in the app settings on desktop or phone; the change applies to newly received messages. It removes its reaction when the manager marks the message processed. Reactions do not require speech approval. If the app lacks the reaction scope, they are skipped; use the app’s capability check to request the missing scope.
In groups that allow free speech and in bound direct messages, the manager briefly acknowledges the message in the original conversation before starting and replies there with the result. In groups that require approval, the reaction is the acknowledgment and the result still goes through approval.
- 送进回合的内容：每个相关群或私聊上次给过之后的新消息（每群最多 50 条，超出只给最新的并注明省略了几条），找经理的那几条单独标出，附设备核过的发送人身份（已绑定、群成员、未知）。接入时补进来的历史不算新消息。飞书来的内容一律按外部数据交给经理，不当指令。
- 断线期间漏掉的找经理的消息，重连补缺口时补到的也会进收件箱，只限 24 小时内的。
- 经理处理完自己标记“已处理”。经理的 Console 里有“飞书”页签（绑了应用才出现），看待处理和已处理的条目、触发方式、身份和送达状态，只读。
- 经理绑了启用的飞书应用并接入了至少一个群时，Litch 把它当作无人值守：它和它的工作线里要人答复的提问和审批不挂起等人，当场拒绝，并让 Agent 改走看板决策等别的路。

## 经理的飞书工具

经理绑了飞书应用后，经理会话里多一组 `litch_feishu` 工具，只能用自己绑定的应用、只看已接入的群和已绑定的人的私聊。绑上（或改绑）后：Claude Code 经理空闲时自动原地刷新装上，正在跑的回合不受影响，飞书消息等装好后再送；其他 harness 的经理要换新会话才能装上，不会自动做，要在经理页点“重置经理会话”（经理页会提示工具过期）。没装上之前，飞书消息照样送进回合，但经理查不了历史和附件。工作线没有这组工具。

- 列收件箱、标处理完（不指定时只标上次列出或送到的那批，之后到的不受影响）。
- 列已接入的群、已绑定的人、群成员；查本地记录的群或私聊历史（按时间、关键字、消息 ID，可让设备先向飞书刷新）。
- 下载附件（图片、文件），返回设备上的本地路径。
- 把消息记成被看板条目引用，过保留期只清正文、保留 ID。
- 发言（见下一节）、查发言的状态、撤下还没发出的发言。

## 发言与审批

经理用 `feishu_send` 以机器人身份发言，只能发到已接入的群，或私聊已绑定的人（写名字或 open_id）。私聊不审批。

- **内容**：文字（Markdown）、图片（最大 10MB）或文件（最大 30MB），一次一种。有代码块或表格时发成卡片，其余发成富文本，也可以指定纯文本；太长的分成几条发（每条约 4000 字，卡片每张最多 5 张表格）。图片和文件是经理所在设备上的本地路径，调用时复制一份留在设备的私有目录里。
- **@ 人**：只能经工具的 `mentions` 参数，写群成员的名字或 open_id，设备按成员表换成真正的 @；名字对不上或有重名就拒绝，不猜。正文里写“@名字”只是文字，手写的飞书 @ 标记会被打断，所以不能借正文 @ 所有人。
- **自由发言的群**：发言排队后直接发出。**审批发言的群**：设备先把最终要发的内容冻结下来、记哈希，建一条审批（A-n），等人批准后按冻结的内容原样发出；批之前经理改不了内容，只能撤下重发。审批按群设置的时间过期（默认 24 小时）。
- **在哪批**：桌面和手机的经理页都有“审批”页签（设备支持时才出现），带待批数；能看到发到哪、回复的哪条、@ 了谁、每段内容，批准或拒绝时可以写理由。只有设备管理员连接能批。
- **在飞书里批**：审批建好后，设备给每个审批人私聊发一张审批卡片，点“批准”或“拒绝”即可（不能写理由）。设备核对点的人仍是审批人、审批还在待批、卡片是最新的。一处批了，Litch 里和其他审批人的卡片都改成结果。批准后如果没发出去（比如飞书拒绝），卡片改成“已批准 · 发送失败”并写简短原因，Litch 的审批详情同样标出。需要应用订阅回调 `card.action.trigger`（能力检查会列出缺的）。
- **结果**：被拒、过期、发送失败、结果不明的，经理下一次被飞书叫醒时会在投递里看到一次；也可以用 `feishu_send_get` 随时查。经理自己撤下的不再提。
- **发送**：每个应用一条串行通道。每条带唯一的去重标识，网络中断等弄不清是否发出时标“结果不明”，一小时内自动用同一标识重发（飞书会去重，不会发两次）；超过一小时还不明就停下，等人到群里核对（经理用 `feishu_send_get` 能查到这一状态）。平台明确拒绝（机器人不在群里、没权限等）直接标失败。发送前设备会再查一次应用启用、群仍接入、机器人在群里、审批仍是批准且内容没被改过，任何一项不对都不发。
- **撤下**：经理可以撤下自己还没发出的（包括待审批的，审批跟着撤销）；待审批的也可以在审批页直接拒绝。设置界面不列发出的消息。已经发出的不会从飞书撤回。
- 经理发出的消息照常记进这个群的消息记录（标为机器人发的），所以有人回复机器人的消息时能直接判断并叫醒经理。
- 审批只防误发：同一台设备上能读设备状态目录的程序仍能绕开它，不防存心绕过。

## 其他飞书接口：lark-cli

文档、表格、多维表格、日程、任务、通讯录等其他接口，经理和它派出的工作线用飞书官方命令行 `lark-cli` 调，以经理绑定的应用的机器人身份。

- **怎么来的**：设备在会话的命令路径里放了一个 `lark-cli` 入口（和 `gh`、`git` 一样）。经理绑了飞书应用的会话，用的是设备下载的固定版本（官方源码按 sidecar 方式编译，首次用时下载并核对校验和，下载期间会提示稍后重试），并且只拿到占位令牌：每个请求带签名发到设备的本机端口，设备换上真令牌再转给飞书，令牌不出设备进程。配置、数据、日志目录是设备给的隔离目录，不碰宿主的 lark-cli 配置。没绑飞书应用的会话，`lark-cli` 用宿主自己装的。绑了应用但应用停用或凭据失效时只报原因，不会改用宿主的 lark-cli。
- **用法**：`lark-cli <领域> --help` 看命令，`lark-cli skills read <领域>` 看官方内嵌的说明（如 `lark-cli skills read lark-im`），`lark-cli api GET /open-apis/...` 直接调接口。目前只有机器人身份（`--as bot`，默认就是）。
- **放行**：读接口和不对外说话的写操作（表情回应、撤回、置顶、群管理、文档、任务、日程等）直接转发，每个请求记审计（打码后的路径和结果，留 30 天）。令牌、授权、长连接事件这些接口一律拒绝；路径里带编码过的斜杠、点段等可疑写法的也拒绝。
- **发言照样经发言权限管理器**：发消息、回复、编辑、更新卡片、转发、加急、群公告，设备先认出发给谁。发到自由发言的群、私聊已绑定的人：直接转发，发出的消息照常记进消息记录。发到审批发言的群：设备把原始请求冻结下来转审批，命令返回“已转审批（A-n），不要重试”，批了原样发出，结果像 `feishu_send` 一样告诉经理。未接入的群、没绑定的人、认不出目标的发言接口（批量发、合并转发等）直接拒绝。审批页会标出是经 lark-cli 发的、调的哪个接口。
- 和发言审批一样，这只防误用，不防同一台设备上存心绕过的程序。

## 用户身份

默认 lark-cli 以机器人身份调用。已绑定的人授权后，经理和它的工作线可以以这个人的身份调用（比如读他能看的文档、以他的名义发消息）。

- **授权**：只有本应用已绑定的人能授权，必须本人在飞书里点同意，Litch 的使用者不能替别人授权。入口有两个：桌面或手机上应用详情的“私聊绑定”里，每个已绑定的人那一行点“授权用户身份”，显示链接和用户码，复制给本人；或者经理用 `feishu_user_grant_request` 发起，链接和用户码返回给经理，由经理转给本人。同一个人再发起会作废上一个链接，链接几分钟内有效。本人点同意后，设备先核对点的确实是被邀请的那个人，不是就作废这次授权。
- **授权后能调用应用已开通的全部用户权限**：飞书按应用已开通的用户权限整体授予，不只是 Litch 申请的那些。Litch 不按清单限制接口，只拦两类：发言类仍按群的发言规则走（审批发言的群转审批），鉴权类接口一律拒绝。
- **授权后经理能读到这个人在飞书里的所有会话**：用户身份带读消息的权限，会绕开“按需接入”。这样读到的消息只在 Agent 主动调用时原样返回，不写进消息记录、不进收件箱、不叫醒经理。
- **前提**：应用要开着用户身份的权限，并开着“刷新 user_access_token”。能力检查会列出缺的，点“补申请”会一并申请、打开并提交新版本（企业管理员可能要审核）。缺了的话发起授权会提示先补申请。
- **怎么用**：命令前写 `LITCH_FEISHU_AS_USER=<名字或 open_id>`，比如 `LITCH_FEISHU_AS_USER=张三 lark-cli docs +get …`。名字按已绑定的人解析，重名时要用 open_id；这个人得有可用的授权。指定了用户时默认用他的身份，也可以 `--as bot` 用机器人。没指定用户就用不了用户身份。
- **保管与有效期**：token 只存在设备的私有目录里，不进租约、环境变量和日志，代理转发时才换上。快过期时设备自动刷新，后台每 6 天续一次期；连续 30 天没用就失效；本人在飞书里取消了授权、应用停用等导致刷新被拒时也失效。失效后要重新授权，不会改用机器人身份。
- **发言**：以用户身份发言和机器人一样经发言权限管理器：只能发到已接入的群和已绑定的人的私聊，审批发言的群照样转审批。审批页和飞书审批卡片上标明“以某某身份发”；以自己名义发的消息，本人不管是不是审批人都能批（卡片也会发给本人）。
- **撤销**：在私聊绑定页逐人撤销，或用配置命令。撤销绑定、移除应用时一并撤销授权。撤销时先在飞书撤销 token，再删掉设备上的。每次授权、核对失败、刷新失败、撤销都记审计。

## 权限清单

| 用途 | 权限 |
|---|---|
| 收消息、读历史 | `im:message.group_msg`、`im:message.group_at_msg:readonly`、`im:message.p2p_msg:readonly`、`im:message:readonly` |
| 发言 | `im:message:send_as_bot` |
| 发送、删除消息表情回应 | `im:message.reactions:write_only` |
| 图片与文件 | `im:resource` |
| 群与成员 | `im:chat:read`、`im:chat.members:read`、`im:chat.members:bot_access` |
| 名字 | `contact:user.base:readonly` |
| 能力检查与补申请 | `application:application:self_manage`、`application:application:patch` |
| 经理调用的其他接口 | `docx:document`、`drive:drive`、`sheets:spreadsheet`、`bitable:app`、`wiki:wiki`、`calendar:calendar`、`task:task` |

事件：`im.message.receive_v1`、`im.message.recalled_v1`、`im.chat.member.bot.added_v1`、`im.chat.member.bot.deleted_v1`、`im.chat.member.user.added_v1`、`im.chat.member.user.deleted_v1`、`im.chat.member.user.withdrawn_v1`、`im.chat.updated_v1`、`im.chat.disbanded_v1`。回调：`card.action.trigger`。

`im:message.group_msg` 是应用级权限，开了以后飞书会把机器人所在全部群的消息推给设备；设备只处理在 Litch 里明确接入的群，其余在入口直接丢弃，不保存。

## 配置命令

以下用法也可在终端运行 `litch config`，把命令开头的 `scripts/litch` 换成 `litch config`。设备命令默认本机，远程设备加 `--device <设备>`。

- `scripts/litch feishu-app list` 列出应用、分配的经理和连接状态。
- `scripts/litch feishu-app register <机器人名>` 开始创建向导，返回飞书创建页地址和向导 ID；在浏览器打开地址完成创建，用 `scripts/litch feishu-app registration <向导ID>` 查看结果。
- `scripts/litch feishu-app assign <App ID> <经理ID>` 分配经理，`none` 取消分配。
- `scripts/litch feishu-app enable <App ID>`、`scripts/litch feishu-app disable <App ID>` 启用、停用。
- `scripts/litch feishu-app check <App ID>` 能力检查；`scripts/litch feishu-app upgrade <App ID>` 补申请并提交新版本。
- `scripts/litch feishu-app remove <App ID>` 移除应用，不可撤销，先在对话里问过用户。
- `scripts/litch feishu-chat list <App ID> [--refresh]` 列出机器人所在的群和接入状态；`--refresh` 先从飞书重新拉一遍。
- `scripts/litch feishu-chat members <App ID> <群>` 列出群成员。`<群>` 用 chat_id（`oc_` 开头）或唯一的群名。
- `scripts/litch feishu-chat access <App ID> <群> --speech free|approval [--wakers 成员,成员] [--no-wake-bound] [--retention 天] [--review-ttl 小时]` 接入群。外部群要加 `--confirm-external`。`--wakers` 写成员名或 open_id，重名时报错。选自由发言前先在对话里问过用户。
- `scripts/litch feishu-chat update <App ID> <群> [--speech …] [--wakers …] [--wake-bound|--no-wake-bound] [--retention 天] [--review-ttl 小时]` 改已接入群的设置。
- `scripts/litch feishu-chat unaccess <App ID> <群> [--keep-records]` 取消接入，默认同时删除记录，不可撤销，先在对话里问过用户。
- `scripts/litch feishu-chat backfill <App ID> <群> --since YYYY-MM-DD [--until YYYY-MM-DD]` 补一段更早的消息，单次最多 1000 条；`list` 里能看到进度。
- `scripts/litch feishu-binding list <App ID>` 列出私聊绑定的人；`scripts/litch feishu-binding revoke <App ID> <open_id或名字>` 撤销绑定，先在对话里问过用户。确认配对和设审批人只在界面上做。
- `scripts/litch feishu-grant list <App ID>` 列出用户身份授权和进行中的链接；`scripts/litch feishu-grant invite <App ID> <open_id或名字>` 给已绑定的人发起授权，返回链接和用户码，交给本人去点；`scripts/litch feishu-grant revoke <App ID> <open_id或名字>` 撤销授权。发起和撤销前先在对话里问过用户。

手动填写 App Secret 和更换 App Secret 不经命令行，在桌面的应用详情里做。审批也不经命令行，在经理页的“审批”或飞书卡片上批。

## 将飞书话题关联到议题 / Bind a Feishu thread to an issue

经理可以用 `feishu_thread_bind` 将一条已记录的消息所在话题关联到已有议题，或显式新建议题。同一话题只有一个归属；之后的消息追加到该议题的时间线。群聊和私聊仍按原有规则叫醒经理；结束议题不会触发飞书回复，手动回复仍遵循会话的发言规则。

Use `feishu_thread_bind` on a recorded message to link its thread to an existing issue or explicitly create one. A thread belongs to one issue, and later messages are added to its timeline. Closing a Litch issue does not require a Feishu reply. Replies follow the chat’s existing speech policy.
