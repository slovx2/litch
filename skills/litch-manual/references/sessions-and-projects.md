# Projects and sessions

新对话页的项目选择器支持按项目名或完整路径搜索，不区分大小写；空格分开的词需全部匹配，名称命中排在路径命中之前。打开后搜索框自动获得焦点，桌面可用上下键浏览、回车选择、Esc 关闭。筛选不会更改当前项目。桌面和手机、本机和远程设备使用相同规则，搜索在客户端完成。

The new conversation project picker searches names and full paths locally, ignoring case. All space-separated words must match, with name matches first. Search is focused when opened; on desktop, use arrow keys to browse, Enter to select and Esc to close. Filtering preserves the current project. Desktop and phone use the same rules for local and remote devices.

Codex 等引擎只提供加密推理、没有可显示摘要时，桌面和手机均不显示空白思考步骤，也不让它覆盖步骤组的汇总标题。回合仍在运行时继续显示工作状态；上下文压缩单独显示。后续收到可读摘要时，思考内容正常出现。

Desktop and phone omit empty reasoning steps when an engine provides no readable summary, including encrypted-only Codex reasoning. Empty reasoning does not replace the step-group title. Working status and context compaction remain visible separately; readable reasoning appears when it arrives.

当 ACP 代理在命令调用中提供摘要时，桌面和手机在步骤单行标题和运行中状态行优先显示该摘要，点开展开框后仍完整保留原始命令与终端输出。读文件步骤显示文件名及行号并归入读取文件汇总，展开参数保留完整路径；步骤清单更新直接渲染为待办进度并在历史回放中还原。

When an ACP agent provides a command summary, desktop and phone show that summary in the single-line step title and live running status while keeping the full raw command and output inside the expanded detail box. File reads show the filename and line range and aggregate under read-file counts with the full path preserved in arguments; step checklist updates render as the native to-do progress and restore in history replay.

侧栏运行标识会随已打开会话的实时回合更新，选中或清除未读不会隐藏运行、等待和后台任务标识。

Claude 明确返回安全拒答时，对话区显示“被 Claude 安全策略拦截”和可取得的原文，回合标为失败，侧栏显示错误。重新打开仍保留该结果；新的成功回合会恢复正常状态。自动收尾提醒如果失败，也会显示错误。Litch 不会自动绕过拦截。

When Claude reports a safety refusal, the conversation shows “Blocked by Claude safety policy” and any available original message. The turn is marked failed and the sidebar shows an error. Reopening preserves the result; a later successful turn clears the error state. Failed automatic wrap-up reminders also show their error. Litch does not bypass the refusal.
回合结束后若仍有后台任务，继续显示后台任务标识。
重新载入会话时，即使只能只读打开，设备返回的后台任务也会同步到侧栏和输入框上方的后台任务条。载入期间任务已结束的，以设备发来的最新状态为准。
从经理建议卡开始的工作线遵循同样的规则；回合中收到追加消息不表示回合结束，运行标识保持到回合完成。
切换到其他会话后，原会话的侧栏状态仍持续更新。

Sidebar activity follows live turns in open conversations. Selecting a row or clearing unread
does not hide running, waiting or background-task indicators. Background activity remains visible
after the foreground turn ends.
Reloading a conversation, even in read-only mode, updates the sidebar and the background task
bar above the composer with tasks reported by the device. If a task finishes during loading,
the latest update takes precedence.
Worklines started from manager suggestions follow the same rules. Additional messages during
a turn do not end it; the running indicator stays until the turn finishes.
Switching to another conversation does not stop sidebar status updates for the previous one.

桌面会话操作菜单按窗口可用高度展开；选项超出窗口时可以滚动。删除仅在 harness 支持时显示。Antigravity 的官方 ACP 入口可在 Litch 中归档和恢复；没有声明删除能力时不提供删除，归档不会删除 agent 原生历史。
Desktop session menus expand to the available window height and scroll only when necessary. Delete appears only when the harness supports it. Antigravity's official ACP entry supports archive and restore in Litch; without native deletion support, Delete is unavailable. Archiving preserves the agent's history.

归档后，桌面和手机的活动对话树及经理工作线列表会移除该会话。可从“已归档”查看完整历史；已打开的对话也会切为只读，点“恢复”后可继续发送消息。本机和远程设备的操作相同。

Archived conversations leave the active conversation tree and the manager's workline list on desktop and mobile. Open them from Archived to read their history. If the conversation is already open when it is archived, it becomes read-only; choose Restore to send messages again. This works the same on local and remote devices.

Claude Code 正在回退或改写当前会话时，桌面和手机会短暂重试打开会话和明确未受理的发送。如果仍未完成，会提示稍后重试；未收到发送应答时不会自动重发。

When Claude Code is reverting or updating a conversation, desktop and mobile briefly retry opening it and sending messages that Claude Code explicitly rejected before accepting input. If the update is still in progress, Litch asks you to try again shortly. It does not resend a message when the reply was lost.

桌面侧栏的小时钟可点击或用键盘聚焦后按 Enter/Space，直接查看对应定时任务，不打开会话。带设备色条的会话行不重复显示设备名；桌面悬停色条或会话行查看设备信息，手机保留离线提示与读屏设备信息，打开会话后仍可确认所属设备。
On desktop, click the sidebar clock or focus it and press Enter/Space to view its scheduled task without opening the conversation. Session rows with device color strips omit repeated device names. Hover the strip or row on desktop to identify the device; phones retain offline status and screen-reader device hints, and the conversation still identifies its device.

## 手机输入与键盘

确认添加或保存文字评论后，浮层关闭，焦点回到会话输入框末尾，可直接继续输入；手机同时打开键盘。桌面评论浮层的“直接发送”（按钮或 Cmd/Ctrl+Enter）也会在发送后回到输入框末尾；发送失败时保留评论片并恢复焦点。手机评论框只提供添加／保存，确认后仍按上述规则聚焦输入框。取消评论不抢会话输入框的焦点。

评论和消息编辑弹窗在键盘上方滚动；添加评论只保存在草稿中，不请求 AI 数据同意。iOS 未同意数据使用时，发送编辑后的消息会提示去同意并保留编辑内容；同意后由用户再次发送。

After adding or saving a text comment, the editor closes and focus returns to the end of the conversation draft. Phones also open the keyboard. On desktop, Send now and Cmd/Ctrl+Enter return focus to the end of the input after sending; a failed send restores the comment chip and focuses the input too. Phone comment editors offer Add/Save only and retain the same focus behavior. Cancelling does not take focus to the conversation input.

Comment and message-edit dialogs scroll above the keyboard. Adding a comment only updates the draft and does not request AI data consent. On iOS, sending without data consent shows a review entry and keeps the edited text. After agreeing, send again.

提问卡片与审批说明在键盘弹出后自动滚到完整输入框。空间不足时，按钮随卡片内容滚动，多行文字在输入框内滚动。滚动收起键盘的操作不变。

Question cards and approval notes scroll the full focused field into view above the keyboard. When space is limited, buttons scroll with the card and multiline text scrolls inside its field. Scrolling to dismiss the keyboard works as before.

手机上的看板、设置和长表单会将正在编辑的输入框滚到键盘上方；标题和页签保持原位。添加设备、定时任务与建议任务编辑页的主操作固定在键盘上方，评论、改名和消息编辑弹窗也可直接提交。多行内容超过输入框高度后可在框内滚动。

iOS 可点键盘上方的“完成”收起数字、多行及其他键盘，也可向下拖动表单收起；Android 可滚动表单或使用系统返回键收起。键盘打开时点击表单按钮会直接执行。经理代答后的“重新作答”在独立输入弹窗中编辑。

On mobile, boards, settings and long forms scroll the focused field above the keyboard while keeping page titles and tabs in place. Device, task and proposal forms keep their primary action above the keyboard. Comment, rename and message-edit dialogs can be submitted without hiding the keyboard. Long multiline content scrolls inside its field.

On iOS, tap Done above the keyboard, including numeric and multiline keyboards, or drag the form down to dismiss it. On Android, scroll the form or use the system Back action. Form buttons act on the first tap while the keyboard is open. Overriding a manager's answer opens a separate input dialog.

## 问题与答复记录

答复问题后，原问题卡会更新为已回答。若答复与问题卡在同一回合紧挨着，答案只显示在卡片里；隔了回合、过程或其他消息时，答复也会在发送的位置显示为“题目 → 回答”，与跨会话消息分别保留。

桌面可点击答复中的题目引用跳回已读取的原问题卡；原卡未读取时只显示引用。手机保留题目引用。重新打开会话仍按同样的规则显示，桌面搜索也能找到独立显示的答复。

## 对话文件链接

明确 Markdown 链接与反引号中的路径使用相同的行号规则：`:12`、`:12:3`、`#L12`、`#L12C3`（只定位起始行）。支持 Windows 盘符和反斜杠、带空格的文件名与 PDF、图片文件名。Markdown 地址中的空格请用 `%20` 编码，或把整个地址放在尖括号里。相对路径保留会话工作目录和项目根的候选地址。

点击链接只读取会话所属设备上的文件；同设备项目根外的绝对路径也可打开，不跨设备查找。相对路径依次检查会话 cwd 和项目各根；多个候选内容不同或不能确认相同时，先选择路径。`~` 使用会话设备报告的主目录，旧服务没有报告时提示改用绝对路径。文件浏览要求设备支持有界目录枚举与受限读取；缺少能力时提示升级，不退回整目录或整文件读取。

根外文件的文件树从其父目录开始，目录链接以目标目录为根，不改项目配置。桌面和手机常驻“上一级／打开目录／回项目”三个图标，与路径同排；长路径保留末尾，点路径查看完整路径和设备，桌面也可悬停查看。本机省略设备名，远程保留。浏览位置仅在本次运行内按设备和会话保存，冷启动回项目；无会话时按项目保存。手机换根替换当前页，不累积返回栈。临时目录的搜索仅筛选当前层，每层最多显示设备枚举的前 2,000 项；可手输完整目录路径继续浏览。用户显式打开符号链接时跟到实际目标，位置详情显示“链接路径 → 实际路径”；敏感目录遵守设备系统权限，无二次确认，读取内容不自动发送给模型。预览保留设备端真实路径和字节预算核对，文档自动资源不能逃出自己的资源目录。

手机和桌面的标准 Markdown 文件链接、反引号路径和正文路径使用同一套解析与候选选择。内部跳转保留备选、行号和文档锚点；手机源码页按行号定位，标题锚点的显示取决于文件预览支持。

目录可以用明确链接（如 `[文档](docs/)`）或带末尾斜杠的路径引用。点击后在两端以目标目录为根，目录内容逐层按需读取。

打不开时会区分路径未识别、不存在、设备离线、没有读取权限、设备不支持访问以及主目录未知。`file://`、编辑器 URI 和 UNC 本轮不支持，点击会给出说明。链接详情列出原始地址、规范化路径、已尝试候选，可复制路径；成功打开的文件也可查看这些详情。格式不支持预览与路径不存在分别显示。

新建会话会收到统一的文件链接写法提示，要求使用会话设备上的已存在绝对路径、标准 Markdown 和 `#L行号`。适配器复用已有呈现说明；原生 Codex 仅注入文件格式这一段，沿既有开发者指令机制在恢复、分叉和压缩后保留，不额外叠加通用呈现风格，也不新增工具命名空间。已有适配器会话的工具定义不会被追溯改写。

## 搜索

支持分页的设备打开会话时先读取最近十个回合；向上滚动时继续读取更早的消息。桌面右上角的小按钮可以手动读取或重试，查找栏打开时隐藏；手机向上翻页时继续读取。旧设备仍读取完整历史。

桌面标题栏的文字查找图标“在对话中查找”打开查找栏（浮在对话区右上角，不占整行；顶上的内容会让出位置，不被它挡住）；macOS 用 `Cmd+F`，Windows/Linux 用 `Ctrl+F`。`Enter` 下一处、`Shift+Enter` 上一处，`Esc` 关闭。同一窗口只打开一个查找栏：在另一处打开会自动关闭前一个并恢复其折叠与阅读状态。窄窗口经理页处于看板时，查找会先切到对话。
搜索当前已读取的用户消息、助手回答和过程说明、可见思考摘要、代码块、计划、提问与评论卡片文字。
索引构建或查询失败时显示失败提示，可关闭查找后重新打开重试。
命中尚未显示的早期回合会先显示目标附近内容；收起的过程、思考和卡片会临时展开，再定位高亮，关闭搜索后恢复原折叠选择，并停留在最后命中所在位置；焦点返回打开前的控件。
命令、工具参数和输出、子代理活动、编辑工具的文件差异不参与搜索，也没有“包含工具”开关。
输入查询后会逐页补齐该会话尚未读取的历史，期间显示“正在搜索”；清空查询或关闭搜索停止继续补页，已经读取的内容保留。搜索范围是设备向客户端提供的历史，不代表引擎的全部原生记录。首次选择离当前视口最近的命中；每次最多列出视口附近 500 处，仍按对话顺序上下跳转。达到上限请缩小查询。支持中文、大小写和全角字母归一化。

侧栏顶部的放大镜“搜索会话”（侧栏收起时在标题栏的新对话旁）或 `Cmd/Ctrl+Shift+F` 按标题搜索所有设备，默认包含归档；原生子代理和临时会话不参与搜索。
可按设备筛选，结果显示设备、项目名、harness、相对时间与归档标签，完整路径在悬停提示中。离线设备只搜缓存标题，会话列表未完整读取时在结果下方提示结果可能不全，可点标题旁的 ↻（悬停提示“重新读取会话列表”）重试；读取中按钮禁用，失败单独提示。
空查询先显示最近会话；方向键选择结果，Enter 打开并聚焦目标会话输入框；Esc 取消才返回原控件。结果以标题/时间/归档和设备/项目/harness两行显示；没有项目归属的会话显示“无项目”。点击活动会话打开对话，点击归档会话进入只读历史。每台设备最多显示 100 项，超过时请输入更完整的标题。
全局标题搜索不检索消息正文；手机搜索界面尚未提供。

## @ 引用会话

桌面和手机输入 `@` 可搜索同一设备上未归档的普通对话、子会话、经理和工作线。候选显示类型，也支持按“经理”“工作线”等类型文字搜索；空查询仍按最近更新排序。当前会话、已经引用的会话和隐藏的原生子会话不列出。普通侧栏的经理树过滤不影响这些候选。

On desktop and phone, `@` searches unarchived conversations, sub-sessions, managers and work lines on the same device. Each result shows its type, which is also searchable. Empty searches keep the recent-update order. The current session, already mentioned sessions and hidden native sub-sessions are excluded.

选中后，输入框里的引用显示为会话标签（图标加标题），排队消息、编辑已发消息和对话中的用户消息也显示为同样的标签，点击打开该会话。标签整体删除：光标不会停在标签内部，紧挨标签按退格或删除会删掉整个标签。桌面端可以撤销恢复；复制含标签的文字后，粘贴到同一设备的输入框仍是标签；悬停显示全称，读屏读作“会话：标题”。草稿关闭或重开应用后标签仍在。发给模型的内容不变：正文写作 `＠[标题]`，末尾附会话列表。

手机上长按已发送消息里的会话引用，会打开该消息的操作菜单；短按仍打开被引用的会话。

On the phone, long-pressing a session mention in a sent message opens the message actions; tapping still opens the referenced session.

After you pick one, the composer shows the mention as a session chip (icon and title). Queued messages, the edit box for a sent message and sent user messages show the same chip; clicking it opens the session. A chip is deleted as a whole: the caret never lands inside it, Backspace or Delete next to it removes the chip. On desktop, undo brings it back and copied text keeps its chips when pasted into a composer on the same device; hovering shows the full title and screen readers read "Session: title". Chips survive closing the draft and restarting the app. What the model receives is unchanged: `＠[title]` in the text plus the session list at the end.

## 侧栏「未读 / 最近」

桌面「对话」视图在各设备前显示「未读」「最近」，两组可独立收起。
桌面和手机在「最近」「未读」按项目聚合时，项目初次出现默认收起。桌面「置顶」里的项目、手机设备列表里的置顶项目也默认收起。点击项目标题展开或收起，选择保存在当前客户端，重开后保留；不同设备和分组分别记忆。直属会话与项目行的设备色条按同一列对齐。
Projects start collapsed in Pinned and in Recent or Unread when grouped by project. On mobile this also applies to pinned projects inside a device's session list. Tap a project heading to expand or collapse it; this client remembers the choice separately for each device and group, including after reopening. Device markers on standalone conversation and project rows align in the same column.
点击会话时只高亮实际点击的那一行；同一会话在其他投影和对话树中的副本不高亮。上下方向键与读屏当前项跟随这一行。
对话与经理是两棵导航树，右侧只显示最后点开的会话。切树不换会话、不关闭侧面板或看板，也不取消正在等待身份确认的打开；再点另一个会话才替换上次选择。两棵树各自记住行来源，切回同一会话时不会把最近或未读中的选中行移到设备树。
Chat and Managers are navigation trees. The content follows the last conversation you opened. Switching trees keeps the conversation, panels and pending open request. Selecting another conversation replaces the previous request. Each tree preserves the selected row's source.
刷新列表、排序或新增副本不会转移选择；选中的投影项移除后，选择回到同一会话的对话树行。
Only the clicked row is selected, including for keyboard navigation and screen readers. Other copies stay unselected.
List updates preserve the selected location; removing that projection item selects the same conversation in the tree.
未查看的完成回合显示未读，打开对话或标为已读后清除。支持已读同步的设备会保存读到的回合：桌面或手机查看后，连着同一设备的其他客户端同步清除；重连时补齐。之后的新结果会重新显示未读。
桌面右键设备可“全部标为已读”，右键会话可“标为已读”，后者包含其所有层级的子会话和工作线；经理行在经理树、全部经理列表及最近/未读中也提供完整有效操作菜单，不再仅在有未读时出现。手机在设备、会话、经理及置顶/本地分组的长按菜单中提供对应入口，设备会话页的“更多”也可清整台设备。“未读”标题菜单可清当前客户端全部设备的未读。没有未读时不显示相应操作。标记不会打开会话，也不会清除运行或待处理状态；之后的新结果仍会重新标未读。

On desktop, right-click a device to mark all its sessions as read, or a session to mark it and all descendants as read. Manager rows in the Managers tree, All managers list, Recent and Unread expose their full menu of valid actions regardless of unread state. On mobile, use the corresponding long-press menus or the device session page’s More menu. The Unread group menu clears unread marks across devices in this client. These actions appear only when there is unread content. They do not open sessions or clear running and pending states; new results can become unread again. Read state is local to each client and does not sync across devices.
桌面和手机收起项目时，未读数按展开后的实际会话树汇总。跨项目的子会话计入它显示所在的父会话项目；父项被筛掉、子项单列时，计回子项所在项目。被筛掉、已归档及普通列表不显示的经理工作线不计入。未读后代所需的父链不会被子树折叠或“显示更多”藏住；打开未读子会话清除它自己的标记，打开父会话不会代清子会话。
On desktop and phone, collapsed project unread counts follow the visible conversation tree. A nested child counts toward the parent's displayed project; if filtering leaves the child standalone, it counts toward its own project. Filtered, archived and manager workline rows absent from the ordinary list do not count. Unread descendants remain reachable through folded or paginated ancestors. Open the unread child to clear its mark; opening the parent does not clear its children.
从未读组打开后，当前主项保留在原位置并恢复已读样式，切到其他主会话或离开对话后才移出，避免连续点击打开下一项。未读计数只计算仍未读的主项，最近组不显示总数。
这条规则也适用于子会话：父会话已打开、子会话完成后才进入未读时，读完子会话仍保留整棵树和展开状态；在同棵树内切换不移出。切到其他树、新建对话、设置页或经理模式后释放暂留；清未读不会移除「最近」中的主项。
Opening a child keeps its whole tree in the Unread group, at the same position and with its expansion unchanged, even when the child finishes after the parent was opened. Read rows use the normal style. The tree stays while you browse within it and leaves when you switch trees or leave the conversation. Marking it read does not remove it from Recent.
这是按完成回合记录的已读状态，不是逐条消息的计数。设备服务运行时观察到的完成回合会保留，客户端离线后重连也能补齐；设备服务没有观察到的外部历史不倒推未读。连接旧设备时仍使用各客户端的本地标记。离线标记先在本机清除，重连后以设备保存的状态为准。

最近的空状态提示为“查看满 5 秒或有过操作的对话会出现在这里”（Conversations you view for 5 seconds or interact with appear here）。
最近按本机最后一次查看或操作倒序排列。打开、切换或查看会话，须在当前可见窗口连续停留满 5 秒才更新，时间记录为满 5 秒的时刻；同一段连续停留只记一次。
切走会话、离开对话页、窗口失去前台、最小化或隐藏会清零计时，返回后重新计满 5 秒。打开立即清除未读，不用等待，也不会仅因清未读而进入最近。
发送、插话、回答、批准或拒绝、停止、恢复、提交编辑等成功操作立即更新，不受查看时长限制；
模型输出、定时任务、后台唤醒、子会话自动回报不更新。首次使用从新的查看和操作开始记录，不读取所有历史回填。
最近覆盖连接的各台设备，但不跨客户端同步；离线设备保留缓存条目，归档、删除的会话不列入。
经理也进入最近和未读。工作线及其后代归入所属经理，不单独列为主项；桌面默认收起并在本行显示折叠子项数，点击行首左侧展开箭头展开，不打开对话。
桌面上经理主项的标志槽保留细框（人文外观是圆圈），状态记号照常画在框里，读屏念“经理”；与同级项目、普通对话共享固定的左侧展开箭头槽、设备色条、标志槽和标题起点。
经理和普通对话一样：前台连续查看满 5 秒、或成功发送、答复、追问等操作进入最近；新结果沿用未读标记。读取、标记已读、失败或未受理的操作不计入最近。
从最近、未读、搜索、通知或会话链接打开经理，均进入与经理目录相同的工作台（含看板）；桌面保留当前导航树，最近或未读中的直接点击保留该行选中。手机也打开完整工作台，返回一次回到来源页，不经过经理目录。工作线和普通子会话仍打开普通对话。身份尚未确认时等待目录或摘要，不先展示普通对话。经理树仍不显示这两组。
Managers also appear in Recent and Unread. Their worklines are grouped beneath the manager and collapsed by default on desktop.
Viewing a manager for five continuous foreground seconds or completing an explicit action records a recent interaction. Reading, marking read, failed and rejected actions do not.
Opening a manager from Recent, Unread, search, a notification or a session link opens the same workbench and board as the Managers directory. Desktop keeps the current navigation tree and the clicked Recent or Unread row. On phone, Back returns directly to the source page without visiting the Managers directory. Worklines and ordinary children keep their conversation view. Opening waits for session identity when needed. The projection groups remain hidden in the Managers tree.

手机首页在定时任务入口之后依次显示「最近」「未读」，然后是各台设备。「最近」规则与桌面相同：应用在前台、会话页正显示该会话时连续停留满 5 秒才记录；
切到后台、锁屏、下拉通知中心或离开会话页（回到列表、打开终端、文件、子代理页等）都会清零。在手机上发送、批准、停止等操作立即记录。
手机只记录本机的查看和操作，与电脑上的「最近」各自独立。每行以设备色线区分设备，登记了多台设备时第二行写设备名（离线时带“离线”），
普通子会话和经理工作线缩进显示在主项下面，不占主项分页名额，点击直接打开对应对话。行尾小箭头展开或收起，照桌面投影默认收起，开合独立记在手机上。
收起时行尾动态点表示后代有未读、等待处理、运行或后台任务，读屏给出数量，包含更深层的后代。设备会话列表使用同样的提示，并让未读和待处理的后代及其父链在折叠时仍显示。
On phone, Recent shows ordinary children and manager worklines below their parent. The compact arrow toggles children, collapsed by default, and remembers the state locally. Children do not count toward pagination. A dot on a folded parent indicates activity anywhere in its descendant tree, with its count available to screen readers. The device conversation list uses the same indicator and keeps unread and waiting descendants, together with their ancestors, visible when folded.
点组头收起或展开；组头「⋯」可切换按项目聚合，并选择默认显示 5 / 10 / 20 条，
「显示更多」每次增加 10 条，设置记在手机上。「未读」组没有未读对话时不显示，收起、聚合和条数与「最近」分开记。

子会话符合条件时列出其主会话，展开主会话可查看整个子树，子会话不单独列出；父会话不在活动目录时不列出孤立子项。
两组默认各显示 5 个主会话，「显示更多」每次增加 10 个，不限总数。组头菜单可分别选择按项目聚合、默认显示 5 / 10 / 20 条，设置在本机记住。
默认不按项目聚合；聚合后项目按组内最新项排序、项目内按时间排序。当前显示的投影包含多台设备时，项目头显示“项目名 · 设备名”；只有一台设备时项目头不重复显示设备名。平铺时每行行首有设备色块；登记了多台设备时每行都显示淡色设备名（本机也显示，离线时带“离线”）。
设备色线与原树一致；新添加设备自动选色优先蓝、紫、灰，已有设备的颜色保持原样。文字名称提供设备区分，不依赖颜色。组头菜单以勾选标明项目聚合状态和默认条数。
最近组的时间是最后查看或操作的时间；未读组是主会话及子会话中最新未读结果的时间。悬停时间可查看口径和完整日期。
项目的新建对话、重命名、颜色、置顶、移动与删除操作与原设备树相同。投影组不受设备树的 harness 筛选影响；原设备树仍保留全部原有条目。
会话菜单打开后，滚动侧栏使该行移动时菜单收起；打开前已经完成的滚动不会关闭新菜单。

## 输入历史与清空草稿

桌面和手机的未发送图片随草稿保存在各自应用的数据目录，退出后重新打开会还原。
发送、移除图片或清空草稿会同步清理存储。图片草稿总上限为 128 MiB（含 base64 编码），
超限或磁盘写入失败会明确提示；当前窗口的图片仍可发送，其他草稿不会被自动删除。

Unsent images are saved in the desktop or phone app’s own data directory and restored on restart.
Sending, removing images or clearing a draft removes their stored copies. Image drafts have a total
128 MiB limit including base64 encoding. A warning explains failed saves; images remain available
in the current window and other drafts are never automatically evicted.

桌面输入框在光标位于开头时用上、下方向键回忆本机输入框实际提交的原文；排队、停止或发送失败后仍可找回，新建会话首句也会记录。每会话保留最近 100 条（相同原文只留最近一次），本机最多保留 200 个会话的记录，重开应用仍可回忆。
会话通信、经理事件、子会话回报、定时任务、后台通知和自动续跑指令不进入输入历史；技能、附件、评论与会话引用的协议展开也不写入。其他桌面、手机、CLI 及升级前的历史不会回填到上键记录中；手机输入框目前没有上键翻历史入口。
仅 macOS：`Ctrl+C` 清空整份草稿（文字、图片、提及、技能、评论及差异批注），`Cmd+Z` 可撤销清空；不打断回合，输入法组字中不处理。Windows/Linux 的 `Ctrl+C` 保持原生复制行为。

发送前可点输入框中的图片缩略图查看大图，适用于粘贴、拖放和选择的图片。桌面按 Esc、点图片外部或关闭按钮返回，焦点回到输入框，草稿和光标位置保留；右上角的移除按钮只移除附件。手机也可点草稿缩略图全屏查看，双指缩放、双击放大，单击关闭后返回输入框。已发送消息中的图片仍可点开查看。

压缩上下文期间的直接插话照普通待发消息显示，不显示压缩排队错误；压缩结束后自动插入仍在运行的回合，手动压缩回合已结束时自动开启普通回合。不支持插话的引擎沿用普通排队方式。

Context compaction does not require resending a message. Immediate messages remain pending and are delivered automatically once compaction finishes. Engines without mid-turn input use their normal queue.

## 过程开合

命令行的运行、完成、失败和拒绝状态使用图标，桌面悬停或读屏可获知含义。命令标题占剩余宽度，过长时省略；运行中也能展开，查看可换行、可选中复制的完整命令。引擎提供过程输出时在下方持续显示，尚无输出时只显示命令。工具调用、命令输出与行内文件差异的展开框默认不折行，点击右上角折行图标可切换自动换行。桌面和手机相同。

桌面步骤组折叠时，待审批命令也显示待审批图标；等待审批期间不计运行时间。

Command rows use icons for running, completed, failed and declined states, with accessible labels and desktop hover text. Long command titles use an ellipsis. Expand a command even while it runs to see and copy its full, wrapped text. Live output appears below when supplied by the engine; otherwise only the command is shown. Expanded tool-call, command-output and inline diff boxes keep unwrapped lines by default; click the wrap icon in the top-right corner to toggle line wrapping. This works on desktop and phone.

桌面和手机只把 harness 原生标明为过程说明（commentary）的文字随过程收起，Codex 保持这一行为。
Claude、Pi、OpenCode、ACP、DSH 等入口推断的阶段不用于隐藏文字；未标明阶段的文字始终按原序显示，中间的工具步骤组各自收起。
Antigravity（agy）的思考默认按常规思考步骤折叠显示。可在设置 → 对话中开启“Antigravity 思考按正文显示”，开启后回合进行中按过程说明正文显示全文，回合结束后随过程自动收起，点开过程摘要可再次查看全文。
Antigravity (agy) thoughts fold like ordinary thought steps by default. Enable **Show Antigravity thoughts as prose** in Settings → Conversation to show them as full progress notes during a turn; they fold with the turn's activity when the turn ends and can be expanded from the summary row.
回合结束仍可显示“已处理”的用时与步数摘要。桌面详细视图仍默认展开过程和工具详情。

桌面对话展开或收起过程、步骤组和命令时，保持被点击行的位置；滚到顶部收起时也保持该位置。
回合结束自动收起时，正在阅读的回答保持原位；Claude 等保留正文的回合也遵循此规则，贴底阅读时继续跟随底部。

桌面的用户消息超过 20 行时显示「展开全部」，展开后显示全文并可「收起」。切换会话保留展开状态；编辑取消、正文更新或窗口宽度变化后仍可展开。用户消息按原文显示，保留空行、编号和 Markdown 标记。手机用户消息直接显示全文。

桌面和手机的运行中回合始终展开最后一段过程，新说明和工具步骤按顺序显示在上下文压缩分隔线之后。
中途插入消息之前的过程，须本段最终回答与工具均已结束才自动收起；最后一段等回合真正结束后按原规则收起。
只有你本人中途插的话才分段；回合中途到的系统消息（回报、后台任务结束、别的会话发来的消息）按时间收在过程里，不分段，摘要行末尾写“· 1 条回报”这类条数。
上下文压缩不会结束过程段。手动展开过过程或仍有运行中的子代理时，不自动收起。

## 复制消息

桌面端悬停或聚焦消息可见“复制消息”按钮。最终回答的复制图标与完成状态、用时、时间共用一行；
输出中及同回合较早回答的图标悬浮在回答右下角，不另占空行。没有工作提示时也不预留空的状态行。
手机端不再在消息下方放复制按钮：长按用户消息选“复制消息”，
长按回答或点回合状态行的 ⋯ 选“复制回答”；别的会话发来的消息和系统消息展开后有一个小的复制图标。
复制成功显示“已复制”，失败会给出重试提示。离线和输出中也可复制当前已收到的全文。
一条回答以消息条目为界：多段过程说明与最终回答分别复制，不合并整个回合；
手机端把长回答分块显示时仍复制该条完整 Markdown，代码围栏和链接原样保留。
用户消息复制正文、附件名称（无名称时用附件类型）、评论编号与完整引用和备注；
会话提及复制显示标题，不复制内部评论指令、会话元数据或图片数据。
折叠的长消息仍复制全文；系统和协作消息展开后的按钮复制其可见原文。

## 访问权限

新建对话按“执行设备 + 实际目录 + harness”保存访问权限。下次在同一范围新建时预填该档位；换 harness 使用它自己的记录，没有记录就使用它的默认档。未选择项目或目录时，每台设备的每个 harness 独立保存一份“无项目”记录。桌面与手机共用设备上的同一份记录，不跨目录、设备或 harness 沿用。

主动从菜单切到完全访问时，是否弹确认由引擎的预设决定；已为当前项目确认过的档位仍沿用确认记录。发送按输入框显示的档位执行，预填完全访问或切换项目后不再要求确认。需要确认的档位没有当前项目的确认记录时，不写入该项目的设备记忆。已记住的档位不再受支持时，界面回到引擎默认档并提示。保存失败或设备不支持记忆权限时，仍可按显示的权限发送。

The permission shown in the composer is the permission used when sending. Choosing Full access from the menu still follows the engine’s confirmation rules; the composer does not ask again on send. If a project requires confirmation and has no confirmation on record, sending with Full access does not save it as that project’s remembered permission.

## 限时允许 / Timed approvals

审批卡上的“限时允许”（时钟图标）展开一行：选 1、4、8、24 小时，或自己填 0.25 到 168 小时，卡片写明到期时刻，确认“N 小时内允许所有动作”后，这个会话里同一类审批在到期前不再询问，当前这张和同会话里同类还在等的卡片一并放行。类别分开计：命令、文件修改、权限申请（各 harness 原生审批）、本机操作（远程会话操作这台电脑）、内置浏览器的网站与下载、Chrome 网站、MCP 工具（按 MCP 服务分开计）。MCP 这一类包括 MCP 工具调用的审批和只有确认、拒绝的 MCP 表单；授予后只放行同一个 MCP 服务，别的服务照常询问。普通会话的授权只管这一个会话。设备支持经理限时允许时，在经理对话里授予会覆盖经理及其整棵工作线（包括之后新开的线），上限为 24 小时。点击输入框上方提示条的剩余时长，可从当前时刻重新设置；工作线会标明授权来自经理，撤销后整个子树都失效。较旧设备仍只授权当前会话。

确认后，按钮显示“正在授权”，处理期间不能再次答复这张卡片。请求已被别处处理或已失效时，卡片会移除。

授权记在会话所在的设备上，按到期时刻计算，设备服务重启后仍在。生效的授权显示在输入框上方（类别和剩余时长），点叉撤销，撤销后立即恢复询问；到期自动失效。会话删除时授权一并删除。本机操作只放行批准授权的那台桌面；它重连后继续生效，手机显示授权适用的桌面名称；修改本机操作授权的时限须在批准它的桌面上进行。

不在限时允许里、仍逐次询问：提问、要填内容或去网页办理的 MCP 表单、计划确认、任务卡与“在这里做”、Computer Use 访问 Litch 自身、浏览器登录交接、开启“操作本机”的确认、命令里提到禁止位置的本机操作、`litch config` 的风险确认。黑名单、“始终允许”与已有名单照旧；完全访问下本来不询问的审批不受影响。设备服务较旧时卡片上不出这个入口。

On an approval card, **Allow for…** (clock icon) opens a row: pick 1, 4, 8 or 24 hours or enter 0.25–168, check the shown end time, then confirm **Allow all for N h**. Until then, that category in this session stops asking; the current card and any waiting cards of the same category in the session are approved. Categories: commands, file changes, permission requests (native harness approvals), actions on this computer (remote sessions operating the desktop), built-in browser sites and downloads, Chrome sites, and MCP tools (counted per MCP server). The MCP category covers MCP tool call approvals and MCP forms that only ask to confirm or decline; a grant approves that one server, other servers still ask. In ordinary sessions the grant applies only to the current session. On supported devices, a grant from the manager conversation applies to the manager and all of its worklines, including lines created later, for up to 24 hours. Select the time remaining above the composer to set a new duration from now. Worklines identify manager grants; revoking one removes it from the whole subtree. On older devices it applies only to the current session.

After confirmation, the button shows that access is being granted and prevents another response to the same card. If the request has already been answered elsewhere or has expired, the card is removed.

Grants live on the session's device and use an absolute end time, so they survive a device service restart. Active grants show above the composer with the time left; the × revokes immediately. Grants expire on their own and are removed when the session is deleted. A grant to operate a computer only covers the desktop that approved it, including after it reconnects. On the phone, the grant shows that desktop’s name; change its duration on the approving desktop.

Still asked every time: questions, MCP forms with fields to fill or a web page to visit, plan confirmations, task cards, Computer Use access to Litch itself, browser sign-in handovers, turning on "Operate this computer", machine actions that mention a blocked location, and `litch config` risk confirmations. Blocklists, "Always allow" and saved lists work as before; approvals that full access already skips are unchanged. Older device services do not show the entry.

## Projects

A project is a folder on one device. Sessions of every harness in that folder are listed under it, and
the side panel (files, diff) and terminals follow the project.

- `scripts/litch projects list <device>` lists the device's projects with their paths (arguments of
  the project actions: `scripts/litch projects --help`).
- `scripts/litch projects add <device> <path>` adds a folder as a project. The path is on that device
  (absolute, or `~/…`); the folder must exist there. A folder that is already a project on that
  device can't be added again (trailing slashes and `~` are normalized before comparing).
- `scripts/litch projects remove <device> <project>` removes the project from the sidebar. The folder
  and the sessions in it are not deleted; the sessions show under "No project" or wherever their working
  folder fits.

In the UI: Add project… on the device's menu, the **+** on the built-in Projects group, or in the
new-session project picker. In the dialog, type the folder, pick one used by sessions not in a project,
or press Choose…; if the folder is already a project, the dialog says which one, **Add** stays disabled
and **Go to project** jumps to it. Choose…: on this computer it opens the system folder dialog, on a remote device (and in the
phone app) it browses the device's folders in place (Up, tap a folder to go in; hidden folders are not
listed); rename, color, pin, move to a group (or back to Projects), reorder and delete
from the project's menu. Groups (sidebar folders) are made from the device menu (New group…). Projects
that are not pinned or in a group are listed under the built-in Projects group (it can't be renamed or
deleted). In the sidebar, drag a project onto a group's title row to put it at the end of that group
(the row lights up), or between two projects to place it there (a line shows where it lands); dragging
it onto Projects takes it out of its group. Drag a group's title row (or Projects') above or below
another group to change their order, or use Move up / Move down in its menu; the order is remembered
on this computer only. Sessions can be dragged onto Pinned or a group's title, or back onto their own
project. The phone app shows the same groups but has no dragging. Arranging the
sidebar (groups, pins, order) is not available through the command; tell the user how to do it in the
sidebar.

### Desktop pinned and local groups

Pinned sits at the top of the sidebar and merges the pinned sessions and projects of every device into
one flat list. Each row starts with a small bar in the device's wire color, separate from the sub-session expand arrow, and shows the device name
(and "offline" when it is). Recent and Unread rows use the same marker; when grouped by project, the
project row carries it too. The device name appears once more than one device is set up. In Recent and
Unread an offline device shows a dashed bar instead of the word "offline", so the title keeps its room;
the device name's tooltip and screen readers still say "offline". Pinning still lives on each device (pin and unpin need the device online and
able to organize); only the order is local: drag rows, or use Move up / Move down, and the order is kept
on this computer only. A pinned session appears only in Pinned, not again under its device,
in Unread or a local group. Recent still includes pinned sessions and sessions in pinned projects after you view or interact with them, with one row per main conversation. Pinning still takes a session out of its device group, as before.

Local groups are folders that live only in this desktop app (nothing is synced or sent to devices) and can mix sessions and projects from any device. Each group is its own block at the top level of
the sidebar, next to Pinned; with no groups nothing is shown. Create one from the **+** menu at the top of
the sidebar (New local group…; the **?** beside it explains what local groups are), by right-clicking an
empty part of the sidebar, or from a session or project's menu (Add to local group → New local group…). Collapse a
group from its title; rename, reorder (drag the title or Move up / Move down) and delete it from the
**…** on its title (deleting removes only the group). Add sessions or projects by dragging them onto a group
or from their menus, reorder by dragging or Move up / Move down, and remove with "Remove from …".
This works while a device is offline. Sessions and projects in a local group still appear under their device. Expand a project to see its sessions; a session explicitly added to a local group takes precedence over its project, so each session appears once across local groups. Each member belongs to at most one local group. A
member that is pinned is counted as "N more in Pinned" and returns to its place when unpinned. Managers, scheduled-task
sessions and sub-session trees look the same as in Recent: a manager keeps its frame, and collapsed
sub-sessions or work lines show as "N sub-sessions". Members
that can't be shown stay as a placeholder you can remove: not loaded yet, archived, deleted, not in the
list, or device removed. The file is `sidebar-organizer.json` in the app data folder (a `.bak` keeps the
previous version); if it is damaged or from a newer Litch, local groups are read-only and the file is
left untouched.

置顶区在侧栏最上方，合并所有设备的置顶对话和项目，每行有设备色块和设备名，同级项目、普通对话和经理共享统一的左侧展开箭头槽、设备色条、标志槽与标题起点（叶子行保留等宽空位）；置顶资格仍存在各设备上，先后只在本机排序。置顶项目展开后多缩进一层并以竖线连接，和设备里的项目一样先列前 5 个对话，其余收在“显示更多”后面，可再收起；子会话跟着父会话显示，不占条数；从搜索或通知打开收着的对话时会自动露出。
「最近」「未读」的行用同一个设备标记（按项目聚合时项目行也带，项目内会话多缩进一层且不重复画色条）；登记了多台设备时才写设备名。设备离线时色块画成虚线，行上不写“离线”，以免挤占标题；悬停设备名和读屏仍会说明“离线”。
桌面本地分组只保存在此客户端（不同客户端之间不同步），可混装各设备的对话和项目，设备离线时也能整理；组里的对话和项目照常显示在原设备下，已置顶的在分组内不重复显示。「最近」仍收录查看或主动操作过的置顶对话及置顶项目内的对话，同一主对话只显示一行；「未读」继续排除置顶区已有的对话。每个本地分组直接是侧栏最外层的一块，与「置顶」并列，没有分组时不显示。从侧栏顶部的“+”菜单（“新建本地分组…”旁的问号说明用途）、侧栏空白处右键或对话、项目菜单“加入本地分组 → 新建本地分组…”新建；组标题可收起，标题行尾的“…”可重命名、上移下移、删除，也可拖动标题排序。组内项目、普通对话、定时任务会话与经理行同级对齐：项目保留标识和设备副标题，经理保留经理框，折叠的子会话和工作线数量直接收进本行，点击左侧箭头展开，不另起一行。
项目可从置顶区、设备目录或另一个本地分组拖入，组内也可拖动排序；项目菜单可加入或移出本地分组。项目可展开查看对话；显式加入分组的对话优先于项目内的同一对话，跨本地分组只显示一行。每个成员最多属于一个本地分组。置顶项目加入本地分组后仍在置顶区显示，组内计入“另有 N 个在置顶区”，取消置顶后回到组内原来的位置。
同一台设备上，已是项目的目录不能再添加：比较前去掉末尾斜杠并展开 `~`。添加项目对话框在填入这样的目录时显示“已在项目「名称」中”，“添加”不可用，可点“转到项目”跳到那个项目；手机和 `litch projects add` 同样拒绝。

侧栏顶部的“+”菜单汇集常用的新建入口：新对话、添加项目（多台在线设备时先选设备）、新建本地分组、添加设备，各项打开与原入口相同的页面或对话框；在侧栏空白处右键弹出同一份菜单，在会话、分组、设备等条目上右键仍是各自的菜单。
手机首页不提供设备之上的置顶和本地分组，也不提供加入本地分组的长按入口。置顶会话、置顶项目和设备已有分区仍在各设备的列表里显示，原置顶／取消置顶和移出设备分区等操作保留。手机原有本地分组文件不删除，并保留其中的项目成员；设备端置顶和分区数据不改变，桌面继续照常使用。

Phone home screens no longer show cross-device Pins or Local groups, and session menus no longer offer local-group actions. Pinned sessions, pinned projects, and existing device sections remain inside each device's list, with the existing pin, unpin, and remove-from-section actions. Existing phone-local group files, including project members, are retained. Device pin and section data is unchanged and remains available on desktop.

本地整理文件升级到版本 2，现有版本 1 的会话分组会保留。旧客户端读到新版本文件后停用本地整理，不覆盖文件。

Local organization files use version 2. Existing version 1 session groups are retained. Older clients disable local organization when they read the newer format and leave the file untouched.

## Sessions

会话可以在后台任务运行期间切换；离开大对话或关闭其后台任务面板，不需要等待任务结束。
切换只释放当前界面的会话订阅，不会停止设备上的 Agent 或后台任务。

桌面窗口不在前台（切到其他应用、最小化或被挡住）时，运行中的闪烁记号、后台任务的呼吸记号和提示条、输出光标停止动画，
保持静止的记号，形状和颜色仍区分运行、等待、未读；回到前台后恢复。动画按步跳变而不是平滑过渡，以减少耗电。
When the desktop window is not in front (another app is active, or the window is minimized or covered), the
running mark, the breathing background-task mark and pill, and the output cursor stop animating and stay as
static marks whose shape and color still tell running, waiting and unread apart; they resume when the window
comes back. These animations step rather than glide, which keeps redraws and battery use low.

### 侧栏中的子会话

桌面「对话」树将真子项（项目内会话、子会话与经理工作线）多缩进一层显示在父项下方，并以竖线从父项展开箭头下方连接。同级项目、普通对话、经理和占位行统一固定的左侧展开箭头槽、设备色条（聚合区顶层）、标志槽与标题起点；叶子行在箭头槽保留等宽空位，展开/收起、悬停或选中均不跳位。
收起父会话后，设备目录仍显示当前选中、待处理和未读的子会话（未读会话仍受 harness 筛选影响）；其余未显示的子会话数量直接收进父行本行（全收起显示 `N`，已有部分子会话露出时显示 `+N`），悬停和读屏说明完整数量，不再另起一行单独的汇总入口。筛选或显示开关隐藏的子会话不计入该数量；全部已显示时不显示折叠数量。点击行首左侧展开箭头展开或收起，不打开对话。
手机端仍使用父会话行上的箭头和数量展开、收起，没有单独的数量汇总行。

In the desktop Chat tree, projects, regular conversations, and managers at the same level share a fixed left expand-arrow slot, device color bar (at top-level aggregated groups), status/role mark slot, and title start column; leaf rows reserve the same arrow width so only true children (project sessions, sub-sessions, and worklines) indent one level further with a vertical guide from the parent arrow. Clicking the left arrow expands or collapses children without opening the conversation, and hovering or selecting never shifts icons or titles. Folded child counts appear inline on the parent row (`N` when fully collapsed, `+N` when unread, waiting, or selected children remain visible) instead of adding a separate summary row below.

### Opening from outside the sidebar

With **Automatically locate conversation** enabled (sidebar More menu, on by default), opening a session from a notification, task card, link, manager workline or pending activity reveals
its device, project/group and parent chain and highlights the row. It scrolls only if the row is out
of view. Clicking a row already in the tree does not reveal or scroll it again. A hidden sidebar stays
hidden and locates the row when reopened. A single-group view returns to the full list.
Filters and display switches are preserved; when the target cannot be shown, its nearest visible
ancestor is revealed. Archived previews do not select a sidebar row.
With this option off, opening a conversation still selects its existing row but does not expand
groups or scroll the tree. Back/Forward navigation and notifications follow the same option.

Chat and Managers only switch the sidebar tree. They share the same current session or page;
switching trees leaves the content, panels and pending session opening unchanged. External entries
also keep the current tree. Managers always open their full workbench, regardless of entry.
Back/Forward changes the content without switching trees. Archived or deleted sessions are not restored.
Managers and the global suggestion list: see [Managers and suggested tasks](managers-and-suggestions.md).

直接点击侧栏“未读”“最近”中的经理时，进入经理工作台；工作线仍在原视图打开普通对话。
普通设备树不重复列出经理及其工作线。手机最近中的经理使用与经理目录相同的工作台和默认页签，
返回一次回到原入口；查看对话时按工作台的规则清除会话未读。

### Pending questions and answers

Answer pending wrap-up and asynchronous questions **above the composer**, on desktop and phone.
They survive sub-session reports, schedules, messages and background wakes. Several old and new
questions can coexist; duplicates are shown once. Answering one settles only that question. A message
you type in the main composer settles earlier pending questions together. Automated plan confirmation
follows the same distinction. Automated turns do not count as your answer.

The transcript shows a question only after it is answered, ignored or closed, combining its record
and answers in one card. In partially answered groups only settled questions appear there; the rest
remain above the composer. Answered groups fold to a count and summary; expand to read answers and
other options. In pending questions, clicking an option sends that answer immediately on desktop
and phone. The Send button is only for a custom answer. Desktop answer fields use Enter to confirm and Shift+Enter for a newline; IME Enter
only confirms composition. On the phone Return adds a newline and the card's button submits.

The pending section can collapse while retaining its count. Cards show their age and later
sub-session report count. Replies follow the configured send mode (immediate or queued); cancelling a
queued answer restores the question. **Ignore**, when supported by the device, hides a question
without sending a message or answering it, and syncs across clients/reconnects. Ignored questions
remain visible to the agent in wake/reminder context; obsolete questions should be explicitly
withdrawn through wrap_up. Ignore state is not inherited when a session forks.

Blocking approvals and questions remain in their request cards until answered, withdrawn or their
owning turn ends. The parent also shows direct children's blocking requests above its composer;
expanding one opens the original request card. The model can read a current request id and explicitly
respond when authorized (its descendants, or a user-input turn). Ordinary messages never answer a
request. Secrets, MCP forms and requests owned only by another executor still require the user in the
original flow. Delegated answers leave an audit record in the child conversation.

### Folded turns and mid-turn input

Long desktop conversations load their history progressively so the sidebar stays responsive. Manager reads of Codex worklines also fetch history in pages on a separate connection. A failing history read does not disconnect other worklines. Automatic recovery retries each failing session at most five times with increasing delays; explicit reads remain available. Responses exceeding the transport limit report a size error instead of an unexplained disconnect.
When returning to an earlier reading position, the transcript briefly shows a loading message
while restoring it. You can select another conversation during that time.
切回长会话时，即使阅读位置落在部分露出的回合结尾、前面的长正文尚未排版，首个显示帧也保持离开前的位置。
Scrolling while earlier turns are being filled in keeps your reading position; code blocks and
other inner scroll areas retain their own scrolling.

In the compact transcript, a finished turn with a final answer folds its activity into a full-width
row: elapsed time, supporting counts of commentary/steps/subagents, and any failure, refusal or still
running background work. Click the row to expand. Stopped turns and turns without a final answer stay
open. Every message explicitly marked as a final answer stays outside the folded activity, including
a conclusion followed by a short reply to a message received in the same turn. The detailed view
keeps its usual behavior.

A finished turn that you did not start folds into one row together with the messages that triggered
it, for example "Worked for 1 m 52 s · 16 steps · 2 reports · 1 board update". This covers anything
that is not you speaking in the conversation: sub-session reports, messages from other sessions,
board answers and rule updates, issue activity, finished background tasks, scheduled tasks, goal
continuations and briefings. Every turn gets its own row followed by its own closing text, even when
several such turns come one after another. Inside a turn, messages that arrive while it runs do not
split the row; the activity and mid-turn text are inside it. Expand it to see them in order. A turn
with your own words in it, including a message you send with a report attached and anything you add
during a turn, is shown as usual. A running turn stays live and folds when it finishes. Phone and
desktop behave the same, and unread marks and notifications are unchanged.
不是你发起的回合结束后，连同触发它的消息收成一行，如“已处理 1 分 52 秒 · 16 步 · 2 条回报 · 1 条看板动态”。
不是你本人在对话里说的话都算：子会话回报、会话间消息、看板答复与规矩、议题动态、后台任务结束、定时任务、目标续做、简报。
每个回合各一行、下面露它自己的结尾文字，几个这样的回合连着也不合并。回合跑着时插进来的消息不切开这一行，消息、过程和中途文字都收在里面，展开按时间看。
回合里有你本人说的话（含附着回报发出的、回合中途插的话）就照常显示。正在跑的回合照常实时显示，结束后收起。

Native subagents appear as compact rows with a description, status and elapsed time when available
on desktop and phone. Click a row to open the subagent's conversation. Codex activity markers and
the structured subagent calls used by Claude Code, Pi, DSH and OpenCode share this presentation;
repeated activity markers update the same row within a turn. Generic ACP tool reports without a
subagent identity remain tool steps.

A user message delivered during a turn appears as a regular message bubble. It stays in
that turn and divides its activity into independently expandable segments on desktop and phone.
A system message that arrives during a turn (a report, a finished background task, a message from
another session) does not divide it: it sits inside the folded activity at its place in time, and
the row adds its count, for example "· 1 report".
Segment time appears only when every entry has timestamps. The turn's source appears once at its
start, and completion/total time once at its end. With no mid-turn input there is one activity row.
System events (reports, schedules, messages and manager updates) fold to their source and summary;
expand to read the body. Their open state is remembered per session. Expanded, a sub-session report
shows the sub-session's title and status on one line with the report underneath at the card's full
width. Reports, manager updates, messages from other sessions and unfolded suggested-task briefs are
rendered as Markdown; file links in them open in the file viewer as in answers. Tags such as "Run
manually" or "Sender skips approvals" sit on the card's title line. Desktop and phone alike.

Ordinary sessions are managed in the UI or with session tools; manager configuration has its own commands. What the user can do in the UI, so you can
explain it:

- **Start**: New session (Mod+N) → pick device, project, harness, model, reasoning effort, permissions
  (Read only / In project / Full access, or the harness's own presets) and optionally turn on the
  Plan mode switch → send the
  first message. `scripts/litch open new` brings the user to this page.
  新建页的访问权限和“位置”（本地或新工作树）按所选项目记下的预填。在页上亲手改过的项，换项目后保持所选值；没改过的项随新项目预填。亲手选了完全访问再换到尚未确认完全访问的项目时，发送前需在该项目重新确认。在页上选过的 harness、模型和推理强度同样不随换项目改变。
  On the New session page, the access level and "Where" (Local or New worktree) are prefilled from what
  the selected project remembers. A field you changed on the page keeps your value when you switch
  project; untouched fields follow the new project. If you chose Full access and switch to a project
  where Full access has not been confirmed, you confirm it again before sending. A harness, model or
  reasoning effort you picked on the page also stays when you switch project.
  在已有会话切换模型、推理强度、速度、权限或计划模式时，设置立即保存到会话所在设备的引擎，不需要先发送消息。后续用户消息、定时任务、子会话回报、后台任务及经理事件发起的回合都继承新设置；正在执行的回合仍遵循引擎自己的切换能力。桌面、手机、本机和远程设备使用同一规则。写入失败时显示错误并保留原设置。
  新建页开启的计划模式用于新会话的第一条消息。进入会话时按该会话的能力显示对话参数；会话未单独声明能力时沿用 harness 的能力。
  新建页进入会话时连续保留已收到的正文与提问卡，不因页面交接短暂清空；首个计划问题可直接作答。
- **Worktrees**: on the New session page, when the project folder is in a git repository on a device
  that supports worktrees, "Where" offers Local (the project folder) or New worktree. A new worktree is
  created by the device service with its own branch (named from the first line of the message), so the
  session's changes stay out of the project folder; "From" picks what to branch from: the default
  branch, the current local state (current commit plus uncommitted changes and new files), or any
  local or remote branch. The choice is remembered per device and project. Such a session shows a
  branch mark in the sidebar and a Worktree card in the info rail (branch, base, path; Terminal, Copy
  path, and Restore when the folder was removed). The terminal panel follows the session: in such a
  session it switches to a terminal opened in the worktree (opening one if needed; the card's
  Terminal does the same), and new terminals open there; other sessions of the project switch back to
  one at the project root. The session's menu has "Delete worktree": it deletes the folder and keeps
  the session and branch (uncommitted changes saved as a snapshot, brought back when the session is
  opened again). Ignored files copied when the worktree was made (`.worktreeinclude`, local harness
  settings) are copied again when it is restored. Device settings → Worktrees lists every worktree on
  the device: Remove deletes the folder and keeps the branch (uncommitted changes saved as a snapshot,
  or discarded), Restore brings a removed one back with its snapshot, Remove with branch deletes both
  for good. The Worktree card also has "Merge <base>": it merges new commits from the branch the
  worktree started from (nothing is pushed; commit the worktree's changes first; on conflicts it stops
  and lists the files to resolve in the terminal or by the model). In such a session the Diff tab's
  "All" compares against where the worktree started (its latest common commit with the base branch),
  so committed changes show too ("Since <commit>"); those can't be discarded there. Archiving the
  session removes a clean worktree (the branch stays), keeps one with uncommitted changes (see
  `worktrees.keptDays`), or hands it to a session still sharing it (a sub-session or fork working in
  that folder); reopening or unarchiving the session, or a sharing session, brings the folder back
  (changes made on the branch since then are kept; a clash is left as conflicts to resolve). Deleting
  the session hands the worktree to a session still sharing it, otherwise deletes the folder without
  a snapshot (the confirmation says so).
  Where worktrees go, how branches are named and automatic cleanup: `device-settings.md`.
  The phone app has the same "Where" and "Start from" choices on its New session page; a session in a
  worktree shows its branch in the session list and under the title, and the conversation menu's
  **Worktree** sheet shows branch, base and path with Terminal, Merge <base>, Copy path, and Restore
  when the folder was removed.
- **While a turn runs**: with Settings → Conversation → Sending during a turn set to Send now (the
  default) a message goes straight into the running turn and the button reads Send; set to Queue, or
  when the harness can't take messages mid-turn (or can't take images mid-turn and the message has
  some), it waits in the queue above the composer until the turn ends and the button reads Queue
  (the composer's placeholder says which). Codex, Claude Code, Pi, DSH and OpenCode take images
  mid-turn; Antigravity takes messages and images mid-turn (agy adds them after its current step);
  other ACP agents (Gemini, Qwen and the generic ACP entry) take no messages mid-turn. "Send now"
  on a queued message puts it into the running turn. With nothing typed the button is Stop, which interrupts the turn.
  If an Antigravity system message starts a turn just before you send, **Send now** joins that turn.
  If the turn ends before it can take your message, the message starts the next turn. **Queue** waits
  for the running turn to finish.
  Pressing Enter again while the previous message is still being sent is accepted too (desktop and
  phone): it goes in order, queued or into the running turn per the setting. On the new-conversation
  page the next message waits until the conversation has been created; anything still in the composer
  then (text, images, chips) moves into the new conversation's composer unsent, and the
  new-conversation page starts empty next time.
  发送刚开始、设备尚未返回回合号时也能停止：先暂停待发，回合号到达后停止该回合。此时提交的立即插话先保留在待发中，停止后不再自动插入。
  插话或停止遇到活动回合已变化时，会先核实服务端状态，再按当前回合补发一次。回合已经结束则更新为空闲；仍无法核实或再次冲突时保留待发，不循环重试或重复提交原文。
  如果 Antigravity 的系统消息抢先开启回合，“立即发送”会把你的消息插入该回合；若该回合已收尾，消息会在下一回合发送。“排队”仍会等当前回合结束。
  正常完成后按顺序发送排队消息；上一回合迟到的空闲通知不会阻塞后续队列。
  停止或回合失败后，本客户端尚未发送的消息暂停，不会自动开启下一回合。桌面和手机输入框上方一行头
  “⏸ N 条待发 · 全部发送”，下面每条一行，行尾是图标按钮：发送（↑）、编辑回输入框（✎）、移除（✕），
  有悬停提示和读屏名称；桌面悬停或聚焦时出现，手机常显。待发的“发送”和输入框的发送键是同一个箭头。
  排队中的消息同样每条一行，行尾是立即插入（拐进去的回车箭头 ⏎，与发送区分；桌面、手机相同）、编辑、移除，
  手机不另占标题行，第一条前写“◷ N”。输入框有内容时发送键旁出现小开关“含 N 条待发”（默认开）：开着连同待发
  一起发，保持各条消息的顺序与附件归属；关着只发这条，待发的留着。手机的发送、停止是圆形图标键（↑、■）。
  没有回合在运行时，连同待发发送或点“全部发送”会一次全部发出：第一条开启回合，其余按原顺序立即插入该回合，
  全部显示在对话中，托盘清空。输入框为空时按回车（手机按发送键）等同“全部发送”。引擎不支持插话或不能插入带图消息时，
  从该条起仍逐回合发送，顺序不变。
  With no turn running, sending with pending entries or choosing Send all sends everything at once: the first entry
  starts a turn and the rest are inserted into it in their original order, so all appear in the transcript and the
  tray empties. Pressing Enter in an empty composer (the Send button on the phone) does the same as Send all. If the
  harness cannot insert messages, or cannot insert one with images, entries from that point go out one turn each, in order.
  插话状态在气泡左边用一个小记号表示，不占一行：桌面是图标（钟、暂停、圈 i），悬停提示和读屏名称是整句说明；
  手机是小记号，点一下在对话区底部显示整句说明。排队、停止待发、状态待确认分别表示。手机用户消息的发送时刻也在气泡左边。
  正常已发送消息不显示状态记号，读屏名称仍包含状态。“已发送”只表示运行时已接纳，
  不保证模型已经执行。只有明确取消的未消费输入进入待发；状态待确认的消息不会自动重发，核实后可编辑再发。
  Delivery status is a small mark at the left of the bubble on desktop and phone, taking no extra line: an icon on desktop
  with the full explanation as tooltip and accessible name, and a small mark on the phone that shows the explanation when
  tapped. Queued, stopped pending, and unconfirmed messages remain distinct.
  Sent messages have no visible status; their accessible name still includes it. Sent means accepted by the runtime, not necessarily acted on by the model.
  待发原文和附件保存在当前客户端，重启后保持暂停并尽量按 Claude 历史对账；尚不在设备间同步。
  明确取消的插话在本机可靠保存为待发后，从对话中移到托盘；重新发送只显示新尝试，失败仍回到原待发记录。
  切换会话、重读历史和重启后也按输入标识对账，不按相同文字删除消息；没有本机恢复记录的历史消息保留原文。
  托盘单条发送、全部发送都不会提交输入框里的草稿；主发送键仍默认连同待发一起发，编辑待发仍追加到现有草稿后。
  On desktop and phone, a confirmed cancelled input moves from the transcript to the pending tray after its recovery copy
  is saved locally. Resending shows only the new attempt; a failed resend returns to the same pending entry. Reopening
  or restarting uses input IDs, never matching text, to keep that projection. History without a local recovery record stays visible.
  Sending one or all pending entries leaves the composer draft untouched. The main Send button still includes pending
  entries by default, and editing a pending entry still appends it to an existing draft.

  编辑时若现有草稿容纳不下附件，消息仍留在待发列表。此阶段仅 Claude 提供交付状态，其他 harness 只统一停止后暂停队列。
  若界面误以为回合仍在运行、引擎明确拒绝插话，客户端会重新核对回合状态；确认已正常结束后，原消息作为新回合发送一次。
  Claude Code 正在收尾时，明确未被接纳的插话会自动等待回合结束；若已有新回合，会按当前回合补发。结束通知先到时，客户端仍等待插话应答；若连接断开或应答超时，消息保留为状态待确认。
  During Claude Code turn completion, a message that was explicitly rejected waits for the turn to end, or is inserted
  into the new turn if one has already started. The client waits for the insertion reply even if the completion
  notification arrives first. If the connection drops or the reply times out, the message stays unconfirmed.
  无法确认状态时，消息和附件保留为暂停待发，可在状态恢复后点击“发送”。停止后的核对若超时或被新通知打断，下次发送会重新核对；Claude Code 等引擎报告回合不一致时也会核对，不会一直等待旧回合结束。用户在核对期间点停止，仍须明确恢复发送。
- Child sessions show their harness in the sidebar/list, cards and details. A successful user message
  during an automated turn makes that turn user-driven.
- **Approvals and questions** appear as cards above the composer: commands, file changes, extra
  permissions, MCP tools (Allow once / Allow for this session / Always allow / Decline / Decline and
  stop, or decline with a note for the model); multi-question forms; plan confirmation (Run the plan /
  Ask for changes / Not now).
- **Per message**: Fork a new conversation from here; Edit (the message turns into an editor in place,
  a dialog on the phone; nothing changes until Send, Esc or Cancel restores it. Send removes that
  message and everything after it, then sends the edited text as a new turn; files are only restored
  where the harness supports it, the note under the editor says which. Comments, mentioned sessions and
  inline images are resent; device-disk images, audio, files and skills are not, the editor lists
  them). On a message sent while the turn was running, both cut at that message and keep the earlier
  part of the turn; harnesses that can't cut inside a turn (only Claude Code can) don't offer them
  there. On the phone, long-press the message.
- 停止后两端立即显示“正在停止…”，禁止重复点击；引擎受理后仍等待回合终态，不会提前显示已停止。
  编辑较早消息时，后续历史清理和引擎处理仍可能需要时间；以完成后的界面状态为准。
  确认消息编辑后显示“正在应用编辑…”和待替换的原消息，等待时不可重复提交或取消。
  等待超过 30 秒会提示尚未确认结果；收到结果后更新，失败时保留编辑内容并显示原因。
- **Composer**: `/` for commands and skills, `@` to mention a file, attach images, files and folders
  (dragged or pasted; files and folders are mentioned by path, never uploaded). Remote devices take the
  contents of text files only; other files and folders on this computer go by their path here only when
  the device has "Operate this computer" on, so the agent reads them with `litch_machine`. Context meter. In an existing session, clicking the meter shows context
  usage and a Compact context button (dimmed with the reason underneath while a turn runs or when the
  harness can't compact; Antigravity compacts once the session reports agy's `/compact` command). When the harness is signed in with a subscription (Claude Code with an
  Anthropic subscription, Codex with ChatGPT) it also lists the plan limits: the 5-hour and weekly
  limits, per-model weekly limits when there are any, how much of each is used and when it resets. API
  keys and third-party providers have no plan limits, and those rows are not shown.
  Compaction shows in the conversation as a divider: “Compacting context” while it runs, “Context
  compacted” when done (manual and automatic alike), “Compaction didn’t finish” when it was cut short.
  In Claude Code, background notifications that continue after manual compaction run in a separate
  normal turn with the session’s own permissions; they do not inherit compaction’s temporary
  read-only restrictions.
- **Side panel**: Files (tree, search, read-only viewer, add a file to the conversation), Diff (all /
  staged / unstaged, stage, unstage, discard, comment on lines; comments go with the next message),
  Browser, Suggested tasks, Background tasks, Goal, Side chat.
  从回答里的文件改动点“在差异里看”可定位该文件；连续打开不同文件时，会分别确认各自的最新改动。
- **文件自动刷新**：桌面和手机打开文件页时，展开目录中的新增、删除和重命名自动更新，保留展开和选中状态。当前预览随文件改写重新读取；删除或重命名后原路径显示不存在。可见目录和当前文件每轮对账完成后隔 5 秒核对元数据，变化后补读，补回缺失或迟到的监听通知；不扫描收起的子目录。桌面窗口重新获得焦点时补读一次。关闭面板、隐藏窗口或离开手机文件页时停止相关监听和对账，重新打开或重连后重新读取。批量变化会合并；设备不支持 `fs/watch` 时对账仍工作，也可手动刷新。设备繁忙、后台调度或连接较慢时刷新可能延后。
- **在文件管理器中打开本机文件**：本机文件不显示另存操作。文件树的右键菜单、源码和渲染预览的标题栏与右键菜单、附件卡片提供此入口；对话中的文件链接打开预览后也可使用。macOS 显示“在 Finder 中打开”，Windows 和 Linux 显示“在文件管理器中打开”。文件会打开所在目录并选中，目录则打开自身；文件已删除或无法访问时会明确提示。远程会话中标为本机的附件仍按本机文件处理。
- **远程文件另存到本地电脑**：远程设备的文件树右键菜单、当前预览的右键菜单及标题栏、附件卡片均可选择“另存到本地…”。系统保存对话框的目标属于运行客户端的这台电脑，默认使用原文件名，重名确认由系统处理。传输显示进度并可取消；完成后可打开文件或显示所在文件夹。只支持单个普通文件，需要设备服务提供 `fileDownload`；不支持时提示升级，不回退整文件读取。大文件按 256 KiB 分块读取和落盘；来源变化会停止，完成前不覆盖目标。手机文件页提供“另存到手机”，逐块传输后交给系统保存或分享。
- **回答中的 HTML（桌面和手机）**：回复和看板正文支持有限的 HTML，包括表格单元格内的 `<br>`、基础文字格式、表格及可点击展开的 `<details>`。代码中的标签仍按原文显示。脚本、网页嵌入、表单与自定义样式不会生效；HTML 链接沿用 Markdown 的打开方式，外网 HTML 图片需点击才加载。
- **HTML in replies (desktop and phone)**: Replies and board text support a limited set of HTML, including `<br>` inside table cells, basic formatting, tables and expandable `<details>`. Tags in code are shown verbatim. Scripts, embedded pages, forms and custom styles are ignored. HTML links open like Markdown links, and external HTML images load when clicked.
- **对话中的数学公式（桌面和手机）**：`$…$` 在正文行内显示，`$$…$$` 单独占一行，即使写在列表或加粗文字里。较长的公式可横向滚动。代码和未写完的公式按原文显示；复制 Markdown 保留原始公式和美元符号。
- **Math in conversations (desktop and phone)**: `$…$` renders inline and `$$…$$` displays on its own line, including inside lists and bold text. Scroll long formulas sideways. Code and unfinished formulas show as written. Copy Markdown preserves the original formulas and dollar signs.
- **Images in replies (desktop and phone)**: `![description](path-or-url)` displays a thumbnail.
  Relative paths use the conversation's working directory; absolute paths may point anywhere on
  its device. Paths containing `..` and network shares are rejected. The device probes content before
  reading the image, so a renamed non-image does not become a preview. Click to enlarge: desktop
  supports zoom, drag, previous/next, copy, save and Show in file browser; phone supports pinch and drag.
  HTTP/HTTPS images are lazily downloaded by the conversation's device, without cookies or Referer,
  using public-IP-only DNS-pinned connections. Private addresses and unsafe redirects are rejected.
  Old devices and failed external downloads remain links; the viewing app never downloads directly.
  Static PNG/JPEG/GIF/WebP and safe SVG are supported, with 8 MiB/image and 1 MiB/SVG limits. Corrupt,
  animated or oversized images become file cards. Plain links and code do not embed media.
  Audio/video embedding and tool-image history recovery are not part of this first image release.
- **File previews (desktop)**: the Files tab opens tree/search results and file links read-only.
  Markdown renders by default (Source is available; line-number links open source). Static images
  and SVG can zoom. PDF supports pages, scroll, zoom and text selection. CSV/TSV shows strings, never
  evaluates formulas, and offers source for cropped fields. Static HTML disables scripts, forms,
  navigation and external resources. Short MP3/WAV/MP4/WebM media has manual playback; codec support
  depends on the system. DOCX approximates document layout; XLSX shows sheets and saved formula
  results without recalculation, with basic number/date formats, merges and limited frozen panes.
  Unsupported formats include DOC, XLS, PPT and PPTX. Previews do not reproduce every Office feature.
  Project-relative images/links stay inside the project root; remote images, active SVG, PDF actions,
  macros and encrypted Office files are not opened. Size/complexity limits show a reason (PDF:
  20 MiB/200 pages; Office: 10 MiB compressed/40 MiB expanded; media: 16 MiB). Large table previews
  are cropped with a notice. Use the original application for editing or full fidelity. Preview
  fonts do not follow Conversation text size. A device without preview support offers its ordinary
  source/type view.
- **Viewing files with more room (desktop)**: the expand button at the right of the open-files bar
  lets the preview cover the whole work area (conversation and info panel); the sidebar and title bar
  stay. While expanded, the file tree, folder navigation and side-panel tabs are hidden, and the
  previous/next buttons step through files in the same folder (available when that folder is expanded
  in the tree). The button again, or Esc, restores it; switching session or side-panel tab, or closing
  the panel, also restores it. The button at the left of that bar hides the file tree while files are
  open so the preview gets the full panel width; Litch remembers this choice like the tree width. Click
  an image preview, or an image inside a Markdown preview, to open the full-window image viewer: Fit
  and 100%, zoom with the wheel or a trackpad/touch pinch around the pointer, drag to pan, copy and
  save; Esc or a click on the background closes it and focus returns to the image. Works the same for
  files on remote devices.
- **更大的文件预览（桌面）**：打开的文件那一栏右端的“铺满工作区”按钮让预览盖住整个工作区（对话和信息栏），侧栏和标题栏保留。铺满时文件树、目录导航和侧面板标签栏隐藏，可用“上一个／下一个”在同一目录的文件间切换（该目录需在文件树中展开）。再按一次或按 Esc 还原；切换会话、切换侧面板标签或收起面板也会还原。同一栏左端的按钮可在打开文件时隐藏文件树，预览占满面板宽度；这一选择与文件树宽度一样会记住。点图片预览或 Markdown 预览中的图片打开全窗口大图：适应窗口与 100%，滚轮或触控板、触摸屏双指以指针为中心缩放，拖动平移，可复制、保存；按 Esc 或点背景关闭，焦点回到图片。远程设备上的文件同样适用。
- **手机文件预览**：PNG、JPG/JPEG、静态 GIF/WebP 支持双指缩放、拖动平移和双击复原。
  图片上限 8 MiB、2000 万像素、单边 16384 像素；动画图片暂不预览。SVG 显示源码。
  PDF 使用离线渲染器逐页查看，也可缩放和平移；上限 20 MiB、200 页，每次仅保留一页画布。
  加密、损坏、超限或处理超时的文件会显示原因，并提示在桌面查看；设备服务没有预览能力时提示升级。
  短音视频按内容识别，支持 MP3、WAV 和设备可解码的 MP4；上限 16 MiB、5 分钟、2000 万像素，提供播放／暂停，不提供拖动进度或流式播放。离页或进入后台会暂停。
  Office、HTML、压缩包和手机不支持的媒体格式不预览。格式不支持、损坏或超限时显示原因；可复制设备路径，或点击“另存到手机”经系统分享菜单保存。
  PDF 不执行文档脚本、动作或外链，渲染器不从网络加载资源。手机另存按 256 KiB 分块从会话设备读取，显示进度并可取消；源文件变化会停止，不会读取手机上同名路径。
  Markdown 文件（.md、.markdown）默认按文档显示，顶部可切换“预览”和“源码”；带行号的链接直接打开源码。表格和代码块可横向滑动；文档里的相对链接打开对应文件，当前文件树根目录以内的相对图片按图片上限显示，网络图片不加载，Mermaid 每份文档最多画 8 张。超过 512 KiB、1 万行或标记过多时显示原因并可查看源码。手机暂不按标题锚点定位。
  On the phone, Markdown files (.md, .markdown) open rendered, with a Preview/Source switch at the top; links with a line number open the source. Tables and code blocks scroll sideways. Relative links open the linked file; relative images inside the file tree's root load within the image limits, remote images are not loaded, and up to 8 Mermaid diagrams are drawn per document. Files over 512 KiB, 10,000 lines or with too much markup show the reason and offer the source. Heading anchors don't scroll yet.
- **Side chat**: a temporary fork of the current session for asking something on the side. It starts
  with the session's context up to the last finished turn (if a turn is running it stops before it, and
  the main turn keeps going), lives in the side panel's Side chat tab, never shows in the sidebar, and
  is gone when closed (closing one you talked in asks first) or when the app restarts, and may be gone
  after the device was disconnected for a while; New side chat starts over from the main session's latest. Two ways in: the Side chat tab
  (Start side chat), or select text in a reply and choose Side chat (the text goes into the side chat's
  composer as a quote, not sent; with a side chat open the button reads Send to side chat). Selecting
  text in a side chat reply offers Add to main chat instead, which quotes it into the main composer.
  One side chat per session. It uses the main session's model and permissions (changeable in the side
  chat) and the same folder, so it can change files if asked; the model is told to only answer and not
  to continue the main task. Only Claude Code, Pi and Codex sessions have it: OpenCode and generic ACP
  temporary sessions carry no history, and DSH can't fork.
- **Background tasks**: work still running after a turn ends (a background command, a Claude Code
  Monitor, a dsh background job, a long-running Codex command, or a background command Litch gives Pi,
  OpenCode and ACP sessions through its `litch_shell` tools (on by default; each harness's "Background
  commands" setting turns it off). The session counts as idle, not stuck:
  a breathing line above the composer says how many are running, counting running subagents too (on
  the phone a small pill with the mark and the count); clicking it opens the Background tasks tab. That tab lists background commands and the harness's own
  subagents together (running first, then finished ones; type icon, name, elapsed time and status).
  Sub-sessions are not background tasks: they sit under their parent in the sidebar, and you stop one
  from its own page. Click a subagent to open its page below the list, a command to see its output.
  Running commands and monitors have a Stop button on harnesses that can stop them (not dsh, whose
  background jobs can only be listed), and so do subagents of harnesses that can stop one on its own
  (Claude Code; stopping one leaves the turn and the other subagents running). 在 Antigravity 会话中（含重新打开且无前台回合时），可通过输入框上方的后台任务条、桌面右侧“后台任务”页或手机会话菜单进入列表，精确停止单个由 `litch_shell` 启动的后台命令/看护（终止对应进程组并取消自动继续）或旧版 Antigravity 的 Litch 侧结果看护（按钮显示“停止看护”，仅停止历史轮询与唤醒，不会终止 Antigravity 原生子任务）；停止只作用于选中的会话与任务，其他后台工作照常。Antigravity 活跃回合内的原生后台任务（如 `run_command`、`invoke_subagent`）在 ACP 中没有按单项终止的句柄，因此只读显示，不提供单项停止按钮，也不会借停止整个回合替代。In Antigravity sessions (including after reopening with no active foreground turn), open the Background tasks list from the bar above the composer, the desktop right-panel tab or the phone session menu to stop a single `litch_shell` background command/watch (which terminates its process group and cancels automatic continuation) or an older Antigravity Litch-side result watch (labeled **Stop watch**, which stops history polling and waking only without terminating the native Antigravity subagent). Stopping affects only that session and task while other background work continues. Native Antigravity background tasks during an active turn (`run_command`, `invoke_subagent`) have no per-task stop handle in ACP, so they remain read-only with no per-task Stop button and are never faked by stopping the whole turn. The folded
  turn says "N running in the background", and the sidebar row shows a slowly breathing hollow mark
  instead of the spinner. Claude Code, dsh and Litch's background commands (Pi, OpenCode, ACP)
  continue on their own when a task finishes by itself; that turn starts with "Background task
  finished, continuing" instead of a message from the user. A task you or the model stopped does not
  wake the session; when you stop one, the model is told on its next turn that you stopped it. 原生 Codex 在新建 Litch 会话中默认提供 `litch_background.watch/read/cancel`：模型用原生命令执行有限任务，再登记需要结果后继续的 session_id；登记成功后可以结束回合，任务完成后设备自动投递结果并继续。常驻开发服务器和无限监听不登记，不因退出自动续跑。等待一次消息、邮件或构建完成后退出的有限命令，若结果仍用于当前任务，必须登记 `watch`，即使名称叫 watcher 或 listener。后台任务页会提示当前 Codex 版本不支持或会话未安装工具；请升级到 0.163.0 及以上后新建会话。命令权限和沙箱仍由 Codex 管理。Gemini CLI and Qwen Code get no Litch
  background commands. Litch's background commands run on the device the session runs on, as the
  model's own commands do; their output goes to a log file the model can read. They keep running when
  every client disconnects, and stop when the harness's runtime restarts (a settings change, a service
  restart or upgrade) or the session is deleted. A sub-session reports to its parent when its turn ends and says how many
  background tasks are still running, then reports again when they finish (after the turn that
  continues, or right away for unregistered Codex terminals and when the tasks were stopped). If you stopped them, that report
  says so and does not wake the parent. A scheduled run ends with its turn too; when the background
  work finishes later, the run's summary and count are updated and it shows as unread again.
  原生 Codex 登记的任务在后台页显示自动继续状态。停止回合会暂停自动继续，命令本身不会额外被杀；用户明确发送，或经理、父会话通过 `litch_sessions.send` 明确发送新消息后，才会解除暂停。待发消息和自动回报不会解除暂停。取消登记只撤销自动继续，停止命令使用后台页的停止按钮。客户端全部断开时，设备仍可收到结果并继续；设备服务或 Codex 重启不自动续跑，已保存结果仍可读取。自动续跑没有次数上限，可能持续产生模型费用；重复完成只投递一次，交付未确认时不自动重试。官方客户端同时打开同一线程会看到标准回合和工具输出；绕过设备的并发写入不能获得设备侧的原子仲裁保证。
  原生 Codex 在活动回合收到的后台完成结果，在桌面和手机中均显示为“后台任务完成”事件条；重新打开会话或重连后，首屏历史和后续分页保持相同显示，不显示为用户消息。
  Native Codex background completions delivered during an active turn appear as a “Background task completed” event on desktop and phone. Reopening or reconnecting preserves that display in both the initial history page and later pages.
  To stop a task without the Stop button, ask the model or stop the turn. With Pi's "Ask before acting" on, starting a background command is asked about like
  any other command; in OpenCode's read-only permission mode the model cannot start one, and outside
  the project folder it asks first (except with full access). On the phone, the same line (or
  "Background tasks" in the session's menu) opens a simpler page with the same list, where a subagent
  opens its own page and running commands can be stopped; the folded steps and the
  line at the start of a continuing turn look the same as on the desktop.
  Claude 若提示“自行续跑的接入窗口已结束，CLI 仍在运行”，表示本次自动处理未接上，不代表进程或其他后台任务已退出。等当前回合结束后，可在原会话询问已完成任务的结果；先核对结果，不要直接重复执行命令。Litch 不会为这条错误重启 CLI。
  If Claude reports that the continuation attachment window ended while its CLI is still running,
  the automatic turn failed to attach; other background work is not declared stopped. Once the
  current turn ends, ask in the same conversation to check the completed task's result before
  repeating any command. Litch does not restart the CLI for this error.
- **Messages Litch sends for you** show as cards, not as your own message: a scheduled task's run
  ("Scheduled task · <name>", tagged "Run manually" for Run now), a sub-session's first message ("Sub-session
  brief", "Fork brief" or "Handed-off task", with the session it came from, which opens it), and "Do it
  here" on a suggested-task card ("Task card · Do it here"). The card shows the title and the start of
  the task; Show full text shows exactly what the model received, Show less folds it again. A message
  another session sent with `litch_sessions.send` shows as "Message from …" (as below), folded to one
  line until you expand it. These cards sit on the left at the width of the answers; the right side is
  only for what you typed yourself. Desktop and phone alike.
- **To-dos**: the to-do list a harness keeps (Claude Code, OpenCode, ACP agents, Codex) shows in the
  info rail on the right, with the latest list staying until the next one replaces it; when the rail
  doesn't fit it shows in the conversation instead. On the phone a small "To-do 2/6" button sits above
  the composer next to the background-tasks line while steps remain (or the turn is still running);
  tap it to open the list above the composer and Collapse to put it away. In the conversation the
  phone shows one line per list (progress and the current step); tap it to expand the list in place.
- **CJK emphasis**: in replies and Markdown file previews, bold, italic and strikethrough render even
  when the markers touch Chinese punctuation (for example `**“文件”**的`); code and link text stay
  as written. Desktop and phone use the same rules.
- **Mermaid diagrams**: a `mermaid` code block in a reply is drawn as a diagram once the block is
  complete (while it is still being written, the source shows). The block's header switches between
  Diagram and Source and copies the source. On desktop, Enlarge fits the whole diagram in the
  window. Use the wheel or trackpad to zoom, drag to pan, and double-click to fit again. Press Esc
  or use the close button in the top bar. If a diagram can't be drawn, the source shows with the
  reason in the header. On the phone each diagram is a fixed-height card with the whole diagram
  scaled down; tap it for full screen
  (pinch to zoom, drag, double-tap to reset, Source and Copy at the top, Back closes it). Diagrams are
  drawn on the desktop or phone itself, without a network connection.
  桌面端点“放大”，整张图会按窗口空间等比缩放并居中。可用滚轮或触控板缩放、拖动平移，双击恢复适配；按 Esc 或点顶栏的关闭按钮退出。
- **Goals** (Codex and Claude Code only; other harnesses show no goal controls): type `/goal` followed
  by what should be achieved and send it. Instead of a normal message this sets the session's goal,
  and the harness keeps working on it turn after turn while the session is idle, until the goal is
  achieved, blocked, hits a usage limit or runs out of its budget. Each turn it starts on its own
  begins with "Goal not met yet, continuing" instead of a message from the user. A line above the
  composer shows the status, the goal and the time or tokens used, with Pause / Resume and Clear;
  clicking it opens the Goal tab in the side panel, where the goal can be edited (Save, or Mod+S;
  saving also resumes it). Sending `/goal` with different text while a goal is unfinished asks before
  replacing it. Stop pauses an active goal before stopping the turn, so it does not start again by
  itself. `/goal` also works on the New session page. Once the goal is achieved it is cleared right
  away: the line above the composer goes, and "Goal reached · <time>" appears under the last answer
  of the turn that achieved it (until a new goal is set). Only text is accepted (no images or files),
  and a token budget can be shown but not set in Litch. The phone follows the same rules: the goal
  line above the composer (status, time, Pause / Resume, Clear — no confirmation), `/goal` from the
  slash list (also on the New session page), the line at the start of a continuing turn and the
  "Goal reached" line; editing in a side tab is desktop only. For Codex, a goal set in another app on
  the same session shows up here too; if goals are turned off in the Codex configuration, the
  controls disappear for that session.
- **Terminal**: per project; "Put away, keep it running on the device" keeps a terminal alive and
  "Terminals on the device" brings it back. Limits are device settings (`device-settings.md`).
- **Session menu**: pin, move to group or project, rename, archive (undo available), delete (permanent),
  schedule a task for this session, start a sub-session, detach a sub-session.
- **Session names**: Claude Code sessions take the title Claude Code writes; Codex sessions started in
  Litch are named after their first text message is accepted, independently of the main turn
  (switch and conditions in `harnesses.md`). Interrupting the turn does not cancel naming. A name
  the user sets by hand is never replaced.
- **Archived sessions** page: restore, open read-only, delete.
- **归档与子会话**：任意层级的子会话仍有回合在跑、等待用户或后台任务时，整次归档会被阻止，并列出会话名称和标识。先停止子会话再归档。全部停止后照常连带归档，置顶子树仍保留；恢复只恢复选中的会话。此规则同样适用于桌面、手机、经理看板和 `litch_sessions.archive`（含 self）。
- **Archiving with sub-sessions**: any descendant with a running turn, a pending user request or
  background work blocks the entire archive. The error lists its name and ID; stop the listed
  sub-sessions first. Once all have stopped, they are archived together, except pinned subtrees.
  Restoring brings back only the selected session. This applies to desktop, mobile, manager boards
  and `litch_sessions.archive`, including self.
- **Reply style**: sessions that Litch starts (including sub-sessions and scheduled tasks) tell the model
  that replies appear in Litch, which renders Markdown and Mermaid diagrams, and to answer
  conversationally rather than like a terminal. Codex sessions do not get this (Codex keeps its own
  style, as in the official Codex app). The user's own instructions take precedence. It is fixed when
  a session is created: sessions started outside Litch (for example in the official Codex app) and
  sessions created before this version do not have it, and a session Litch created keeps it when
  opened in another app. There is no setting to turn it off.

Native Codex **0.163.0 or later** adds `litch_background.watch/read/cancel` to new Litch sessions. Finite commands that exit after one message or email, or after a build finishes, must register with `watch` when their result is needed for the current task, even if called watchers or listeners. Persistent services and indefinite listeners remain unregistered. Registration permits ending the turn; completion triggers continuation. The Background tasks page explains an unsupported runtime or a session without the tool; upgrade and start a new session as needed.

已登记命令完成后，会话空闲时自动开续跑回合；回合进行中则立即插入同一份结果，桌面和手机显示“后台任务完成”，不显示为用户消息。正在等待审批、提问，或用户已停止、归档、经理暂停时保留结果；上游明确拒绝插话时等待空闲。投递结果不明不自动重试。本机和远程设备规则相同。

Registered completions start a continuation when idle or deliver an in-turn background message while a turn is active. Desktop and mobile show “Background task completed” instead of a user bubble. Pending approvals/questions, user stops, archiving and paused managers still hold delivery; an explicit native steer refusal falls back to idle delivery. Uncertain delivery is never retried automatically. Local and remote devices follow the same rules.

设备日志里的“后台接续”记录登记、完成、排程、仲裁及投递时刻，只含任务/批次/回合标识和状态，不记录命令正文或输出。完成到收到通知慢时，可区分命令仍在运行、待答/停止屏障、原生拒绝插话和模型正在处理当前采样。

Codex 等 CI 等外部事件时，必须先启动有限命令并取得 `litch_background.watch` 的登记确认，才能结束回合等待自动续跑。没有这个工具时，不会仅凭“待唤醒”自动检查；应在当前回合处理完，或明确请经理/用户后续检查。工具在建会话时固定：重启设备服务或 app-server 不会给旧会话补装；升级实际选用的 Codex 后需要新建会话。本机与远程设备遵循同一规则。

Ending a turn does not register a CI wait. Automatic continuation requires confirmation from `litch_background.watch` after starting a finite command. Without that tool, finish within the turn or explicitly ask the manager/user to check later. Tools are fixed at session creation: restarting the device service or app-server does not add them to old sessions. Upgrade the Codex executable actually selected by the device, then start a new session. This applies to local and remote devices.

Antigravity 订阅会话等待 CI、长构建或一次性事件时，先用 `litch_shell.start` 启动有限命令，收到任务号和自动继续的登记确认后才能结束当前回合。`run_command` 启动的进程没有可登记的任务号。常驻服务和无限监听用 `wake_on_exit=false`。多项结果在会话忙时合并，空闲后接续；`read` 读取已完成的结果会消费待投接续。`cancel` 只撤接续，`stop` 才停进程。运行时重启后保留近期任务记录和输出，旧任务不重新投递；下一回合会获知中断，异常退出后仍需核对实际进程和结果。活跃回合内被 Antigravity 转为后台执行的原生命令或子代理也会以只读条目显示在“后台任务”中（无单独停止按钮，可点击查看关联命令输出；需终止时可在对话中要求模型清理或停止当前回合）。

In Antigravity subscription sessions, use `litch_shell.start` for a finite CI wait, long build or one-time event. Wait for the task ID and confirmation that continuation is registered before ending the turn. A process started by `run_command` has no Litch task ID. Set `wake_on_exit=false` for persistent services and indefinite listeners. Results that arrive while the session is busy are grouped for the next idle turn. Reading a finished result with `read` consumes any pending continuation. `cancel` cancels continuation; `stop` ends the process. Recent task status and output remain available after a runtime restart. Old completion notices are not replayed; the next turn learns what was interrupted. After an unexpected exit, check the actual process and its effects before retrying. Native commands or subagents moved to the background by Antigravity during an active turn also appear as read-only entries under Background tasks (without a per-task Stop button; click a command to inspect its output, or ask the model to kill it or stop the turn).

## Claude Code sessions started elsewhere

The Claude Code harness also lists Claude Code sessions started elsewhere on the machine (Claude desktop
app, `claude` in a terminal). They can be opened and continued in Litch, and back in the other app.

- **Read-only while another process has it open**: when the Claude desktop app or a `claude` in a
  terminal still has the session open, the session is read-only in Litch: the composer is greyed out
  with "Another process has taken over this session, so it is read-only here" (中文「此会话正由另一个
  进程接管，这边只读」), and sending, rewinding and compacting are refused. Two processes writing one
  session would fork its history. What the other side does still shows up in Litch every few seconds,
  and the session becomes writable again by itself once the other side lets go.
- **How to make the desktop app let go**: archive that session in the Claude desktop app, or quit the
  Claude desktop app (it keeps a session's process running after the reply, so a session used there
  recently is usually still held). In a terminal, exit `claude`. A session that was written to in the
  last 10 seconds by something Litch cannot identify also counts as held.
- **Going back**: do not continue the session in the desktop app while Litch is still running a turn
  in it; wait until Litch's turn has finished. The desktop app does not check, so this cannot be
  blocked.
- **Settings**: when Litch picks up the session, it takes the model, reasoning effort, permissions
  (bypass permissions becomes Full access) and Plan from what the other app used last. A setting the
  user changes in Litch stays as set; the others keep following the other app. Titles and approvals
  granted for the session are not shared.
- **Context usage** shows how much the last request used; the window size is only known for models
  Litch has run itself, otherwise only the amount used is shown.

## Session trees (sub-sessions)

A session can start **sub-sessions** on the same device, with any harness. They are nested under the
parent in the sidebar, their results come back to the parent, and the parent can be
woken to continue.

- **By hand**: session menu → Start a sub-session… → harness, model, project, context ("Start fresh",
  or carry over the parent's context, which needs the parent's harness), title, task, background
  (only for a fresh start, optional: what the sub-session cannot see of this conversation), and
  "Wake the main session when done". If the chosen harness cannot give the same sandbox as the parent,
  the dialog warns that the sub-session will be looser.
- **By the model**: in sessions of every harness (Codex, Claude Code, Pi, DSH, OpenCode, Gemini CLI,
  Qwen Code, ACP) the model has `litch_sessions` tools: list and read sessions on the device, start
  sub-sessions, send to and interrupt its own sub-sessions, wait for them, and archive or restore
  sessions. `list` now excludes archived sessions by default, including with `scope: "mine"`;
  use `archived: "only"` to find sessions to restore, or `"include"` to list both. Every record
  includes `archived: boolean`; existing arguments remain valid. In a turn you started it may send to or interrupt any session. Once two sessions have
  exchanged a message in any way (a message the model sent, an interruption, a session you mentioned
  with `@` in the other, a sub-session's brief and reports, a Claude Code inbox message), both may
  message each other at any time after that, also after archiving and restoring either (interrupting
  still needs a turn you started, unless it is its own sub-session). It archives a session only after you agree in a message you typed (when its sub-sessions
  have all finished it may suggest archiving them), never one that is still working or pinned; it can
  restore its own sub-sessions any time. Without authorization to start sub-sessions (including earlier authorization still in effect), the model proposes a task card instead. To use another
  harness or model it first looks up what the device offers (`litch_sessions.options`: each harness's
  models as in the model menu, Claude Code's with their provider, reasoning efforts, defaults); a
  harness or model the device does not have is refused with the choices instead of starting a session
  that fails on its first turn.
- **Suggested tasks**: the model proposes work with an outcome of its own that you may want to
  follow separately, including independent steps of an agreed plan. Parts of the current task,
  unfinished work and verification stay in the conversation. Most turns need no card. A next step
  continuing a diagnosis is one question with reply buttons; answering sends your response to this
  session. Wrap-up suggestions appear below the final answer when the turn ends; mid-turn proposals
  appear where raised. Card actions, inheritance, retention and the session/global lists are in
  `managers-and-suggestions.md`. Repeated Start returns the original child, not another session;
  an already settled card reports its actual state.
- **建议卡工作树**：经理及任意层级工作线的建议卡（含 offer）初值沿用经理的工作树设置，模型传参不覆盖它。用户仍可在卡片上改；勾选后会在开始前检查目录，不在 Git 仓库时提示关闭“新工作树”共享目录，或编辑启动目录。
- **Worktrees on manager cards**: proposals and offers from a manager or any descendant workline inherit the manager’s worktree setting, overriding the model’s argument. You can still change the card’s switch. Before starting with a worktree, the folder is checked; outside Git, turn the switch off to share the folder or edit the starting folder.
- **Where an ordinary sub-session works** (devices that support worktrees): when the parent session is in a
  worktree Litch created (or shares one), a new sub-session gets its own new worktree and branch,
  starting from the last commit of the parent's branch (the parent's uncommitted changes are not
  carried over); otherwise it shares the parent's folder. The model can say which it wants; cards,
  the "New session" choice of an offer card and the Start a sub-session dialog have a "New worktree"
  checkbox, preset this way, and what is checked there wins. "Do it here" always stays in the current
  session and folder. A handed-off task gets a worktree only on harnesses that can fork into another
  folder (Codex, Claude Code); elsewhere it shares the folder. On the phone the cards, the offer card
  and "Edit first" have the same "New worktree" switch.
  At most three unsolicited suggestions and four total cards can be raised per turn. To start one,
  click its card or tell the model which one. The model withdraws stale proposals. Wrap-up precedes
  the final answer and may carry no suggestions. A missed wrap-up can trigger one reminder turn.
  Settings for task cards, wrap-up and reminders are documented once in `device-settings.md`;
  these do not remove authorization for explicitly requested sub-sessions. Cards live on the device
  and can be created while no desktop or phone is connected.
- **New task or here**: when the user asks for something unrelated to the current session (after a
  first task has been done in it; the first request is simply what the session is for), the model
  first shows a card with only a title and two buttons, "New session" and "Do it here". New session: the
  model writes the brief and the sub-session starts; if the brief targets a harness that cannot be
  sandboxed as tightly as this session, it does not start and the card turns into an ordinary
  suggested task saying why, for you to review and start. Do it here: the model does it in this session.
  Sending a new message instead of choosing counts as "Do it here". Requests that build on the session
  (corrections, follow-ups, the next iteration, going ahead with what was just suggested) get no card.
- **Hand-off**: when an unrelated message arrives while the model is in the middle of a task, it hands the
  task and its remaining plan to a forked sub-session (a "Handed off to a forked session" card, started
  at once, waking the parent when done) and answers the new message here. The fork starts before the
  current turn, so work done in that turn reaches it only through the remaining plan.
- **Previously authorized sub-sessions**: `start(initiation: "user_asked")` can run in any later turn,
  including wake, reminder and scheduled turns, if you already requested sub-sessions or approved a
  plan that includes them. Approving a goal alone does not authorize separate sessions. Later changes
  or withdrawal of your authorization take precedence. Task cards may be off. Direct starts have a
  separate limit of 16 per parent per turn and 8 direct children running or starting at once; they do
  not consume the 4-card allowance shared by proposals, offers and wrap-up suggestions. The whole tree allows 24 running or starting sessions including the root,
  with maximum depth 4 (root is 0).
  Wider sandbox access still needs confirmation; the 50-wake limit is unchanged.
- **Reports and waking**: when a sub-session finishes a turn, the start of its last answer is handed to
  the parent ("Reports from sub-sessions"). When the parent is idle and its sub-sessions have stopped,
  the parent is woken to continue (up to 50 times per user message; your next message resets the count). The model can set `wake_parent` when starting a sub-session (default true), then use
  `litch_sessions.set_wake(thread_id, wake)` to disable or re-enable waking for its direct children,
  including overriding the setting previously chosen in the UI.
  Reports still arrive while waking is off; enabling it rechecks eligible queued reports under the
  normal wake rules, without overriding stops, failures, scheduled turns or wake limits.
  `list` and `read` include the current `wake_parent` value. Desktop session details and mobile rows
  show “Wake off”. The spawn dialog and Edit first also let you choose the initial setting. Waking happens on the
  device, also when no desktop or phone is connected. Background tasks still running in the parent or a
  sub-session after its turn do not hold it back. Turns run by scheduled tasks report but do not wake;
  a scheduled run in the parent itself carries the reports waiting there. After you stop the parent's
  turn (or it fails) the parent is not woken; waiting reports go with your next message.
  A sub-session you stop or archive yourself does not wake the parent either: the report notes it and
  the parent sees it on your next message. The same goes for a turn you start yourself by typing in the
  sub-session (as in Claude's desktop app): its report waits until you next message the parent. A failed or interrupted turn's report carries its error and
  does not wake the parent (as in Claude's desktop app); it goes with your next message, or with a wake
  another sub-session's report brings. Nothing wakes while another sub-session is still running.
  **Handle now** closes the report panel immediately and shows “Handling reports…” above the
  composer on desktop and phone. You can switch sessions while it runs. A failed delivery stays
  visible there with a retry action; reports remain queued until the device confirms delivery.
  Reports not yet handed over show as soon as they arrive as one small button above the parent's
  composer, next to Background tasks ("Report from …", or "Reports from N sub-sessions"); tap it to
  see them. "Handle now" there hands them over at once: into the running turn, or in a new turn when the
  parent is idle, without waiting for the other sub-sessions. Once handed over they show on the message
  that carried them.
  回报摘录最多 2000 字符，超过时附“已截断 / Truncated”及 `litch_sessions.read` 全文提示。
  模型按需 `read` 时，最近回合回答最多 32000 字符，较早回合最多 4000 字符，超限使用相同截断标记；界面全文读取不受这个摘要上限影响。
  多条回报一起交给模型时，摘录与错误（正文及 JSON 两份）共享 24000 字符预算，必要时进一步缩短并标明截断。
  桌面回报卡、事件条和待交付回报中，回报标题行末尾的小图标（展开全文 / 收起全文）按需读取原回合的完整回答；手机在标题行末尾用小箭头展开或收起。
  后续新回合不会替换历史回报的全文。设备离线、回答被删除或回滚时保留摘录并提示错误，可重试或打开子会话查看。
  桌面对话里“派出了子会话”“交给了分叉会话”的卡片默认只有一行（标题、harness、状态），最近一次回报收着，点行尾箭头展开或收起；点卡片本身打开子会话。
  On desktop, the "Started a sub-session" and "Handed off to a forked session" cards are one line by default (title, harness, status);
  the latest report stays collapsed until you click the arrow at the end of the row. Clicking the card opens the sub-session.
  If a sub-session finishes several turns while the parent is busy, only its latest report is handed over.
  Users can also stop automatic reports entirely; see [Stop or resume reporting](#stop-or-resume-reporting) below.
- **Detach as a standalone session** (session menu or the "Started from …" bar at the top of a
  sub-session) cuts the link.
- **Subagents** started by a harness itself (for example Codex's agents) are not sub-sessions; they show
  in the side panel's Background tasks tab and cannot be messaged directly. In Claude Code sessions, Litch stops
  a subagent that shows no activity for 30 minutes; the turn and the other subagents keep running, and
  the model is told that Litch, not you, stopped it.
- **Messages from other Claude sessions**: Claude Code sessions on the same computer can message each
  other (`ListAgents`, `SendMessage`), including the Claude desktop app's sessions and Claude Code in a
  terminal. A message that reaches a Litch session shows as a "Message from …" card on the left, not as
  your own message, folded to one line until expanded (with "Sender skips approvals" when the sender
  runs tools without asking, and "Open session" or "Open in Claude" when the sender is a Litch session
  or a Claude desktop session); an idle session handles it in a turn of its own,
  a busy one right after its current step. On the sending side the step reads "Message …". This is the
  device setting `harness.claude-code.crossSessionInbox` (on by default), and works only between
  sessions on the same computer. A session keeps the same address while Litch restarts its Claude Code
  process. When another Litch session messages one whose process is not running, Litch starts it
  first and the message opens a turn there; from the Claude desktop app or a terminal, the receiving
  session's process has to be running. Turns a harness opens by itself like this (and turns that go on
  after background work finishes) can still use Litch's session tools (messaging other sessions,
  sub-sessions, task cards, wrap-up) and scheduled tasks when no desktop or phone is connected: the device
  runs those tools itself.

The whole feature can be switched per device with the `sessions.enabled` setting
(`scripts/litch settings set <device> sessions.enabled=false`); remote devices need adapter 0.11.0 or
later. Managers and their worklines are exempt: delegation, reports and automatic wakes continue
when this switch is off. Individual report and wake settings, user stops and failures still apply.

A running client tool does not mean the session needs user input. Browser sign-in approvals explicitly shared by the desktop appear in the parent’s pending section; complete them through the original approval flow. Other approvals held only by a client may require opening that sub-session on that client.


### Stop or resume reporting

在手机上，长按会话树中的子会话，或打开子会话详情右上角的「⋯」，选择「停止回报主对话」或「恢复回报主对话」。经理工作线也可打开对话后从同一个菜单操作。

On desktop, right-click a child session. On the phone, long-press it in the session tree or open
the **⋯** menu in its conversation. Choose **Stop reporting to parent** or **Resume reporting to
parent**. The same controls apply to manager worklines. It requires an online
device supporting the feature; a stopped row shows **Reports off**. The setting is stored on that
device and survives reconnects/restarts.

Stopping reports keeps the child in the tree and leaves its own running/waiting status visible. It
suppresses future automatic completion, failure, interruption, pending-request and background reports,
removes undelivered reports and prevents their wakes. Already delivered reports remain. Other
children still report and wake normally. Resuming does not replay old results; a currently pending
request is reported once after the usual 10-second waiting threshold. Waking also obeys the separate
wake_parent switch. Models can read report_parent through list/read but cannot change this user
control; set_wake only controls waking. There is no litch config command for it.

## 自动定位对话（桌面）

对话树顶部“更多”里的“自动定位对话”（Automatically locate conversation）默认打开，设置保存在这台电脑。
打开时，前进、后退、通知、搜索或其他入口切换对话，都会展开设备、组、项目和父会话，滚到对应行并选中。
关闭时只切换对话，不新增侧栏选中，也不自动展开或滚动；通知打开也遵守这个开关。直接点击侧栏行始终选中该行。
External navigation selects the tree row when automatic location is enabled. When disabled, it adds no sidebar selection; direct row clicks still select that row.
侧栏整体收起时不会自动弹开；开启自动定位后，重新显示侧栏会完成定位。

## 发送普通文件

Markdown 显式链接始终使用括号内的地址；标签中的路径、网址、行内代码和强调仅用于显示。桌面文件链接无法打开时，弹层先显示主要原因和目标路径，“技术详情”默认折叠，可展开查看原始链接、规范化路径与读取记录，底部可复制路径或关闭。从链接打开的文件，文件标题栏有一个信息图标，点开浮层显示同样的技术详情并可复制完整路径，点外面或按 Esc 收起。

Explicit Markdown links use the written destination, even when the label looks like a path or URL. On desktop, file-link errors show the main reason and target first. Technical details are collapsed, with copy-path and close actions below. A file opened from a link has an info icon in its header; it opens the same technical details in a popover with Copy full path, and closes on Escape or a click outside.

桌面可通过选择文件、拖放或粘贴添加文件；手机在输入框“＋”中选择“添加文件”。输入区与发送后的消息均显示文件卡，包含文件名和类型或大小，长名称截断。点卡片在文件面板预览；不支持的格式仍可从桌面文件面板另存。图片沿用图片附件规则。

- 会话在本机：发送文件路径，不复制内容。
- 会话在远程设备且已开启“操作本机”：发送控制端电脑上的路径，模型通过 `litch_machine` 读取。
- 其余情况（包括手机）：先经协议上传到会话设备，再发送设备上的路径。单文件上限 16 MB；空文件可上传。无法访问的文件夹不递归上传。

选取附件只修改本地草稿，设备离线仍可加图、预览图片、移除附件和编辑文字或选项。点击发送时才上传普通文件，上传完成后向模型提交；待上传文件在上传后可预览。图片随消息内联发送。文件存放在会话设备主目录的 `.litch/attachments/<独立编号>/` 下，不同附件不覆盖同名文件；上传失败会尝试清除本次目录。设备服务启动时清理一次，之后每 24 小时清理修改时间超过 30 天的附件编号目录。会话仍打开、回合或后台任务仍在运行时保留；重新引用、打开附件会刷新目录修改时间。无法确认会话状态时暂不清理。清理不跟随软链，不触及附件根目录之外的路径。已自动清理的附件在桌面和手机显示“已清理”，不能再打开；历史中的文件名保留。上传副本不包含后续对源文件的修改。

手机可打开会话设备上的附件；属于控制端电脑的附件需要回到该电脑打开。新发送的文件卡信息保存在消息文本中，重新读取原生历史仍能恢复；既有历史中的裸路径不作猜测转换。

已发送消息的文件卡始终按消息记录的所属设备打开，重开历史也相同。上传过的文件使用会话设备上的副本，原电脑上的源文件移动或删除不影响该副本；未上传的本机引用仍需原文件。文件不存在、设备离线或没有读取权限时，界面显示对应原因；只有明确属于控制端电脑、当前客户端无法访问的文件才提示回到原电脑打开。

Sent file cards use the device recorded with the message, including after reopening history. Uploaded files open the copy on the session device even if the original has moved or been deleted. Local path references still require the original. Missing files, offline devices, and permission failures show their actual cause; only desktop-only references ask you to return to the source computer.
## AI 读取的图片 / Images read by AI

### 桌面图片右键菜单 / Desktop image context menu

对话正文的本机、远程和外网图片、用户发的图片，以及工具结果图片和大图查看器，都支持右键菜单。
菜单只显示当前可用的操作；上下方向键选择，回车执行，Esc 关闭并返回原图。
正文缩略图可选择“查看大图”，大图菜单不重复提供此项。

可复制原图到剪贴板。本机文件可在 Finder、资源管理器或文件管理器中显示；远程文件可“保存到本机”。
文件图片可复制完整设备路径或在文件面板中打开。外网图片可复制图片地址、下载另存，
或在浏览器中打开；浏览器打开方式沿用对话链接的设置。
工具结果图片按需读取原图后复制或下载，不提供文件路径或文件管理器操作。
图片缓存已清理或复制、保存失败时会显示原因。此菜单仅适用于桌面端。
用户图片附件使用随消息保存的内联内容复制或下载，查看大图也复用同一灯箱；草稿大图和内联工具图片大图同样可复制。附件有会话设备的绝对文件路径时，才提供对应的路径与文件操作；标为控制端文件的附件不借用会话设备的文件管理器接口，相关菜单隐藏。

Right-click a transcript image, sent user image, tool result image, or image in the viewer to see available actions.
Copy uses the full image. Local files can be shown in the system file manager; remote files can be
saved to this computer. File images also offer their full device path and the file panel. Web images
offer their address, download, and browser opening using the conversation link preference. Tool
images have no file path actions. Use arrow keys and Enter, or Escape to dismiss the menu.

工具读取图片、MCP 返回图片或浏览器和 Computer Use 截图时，对话的工具摘要右侧会显示一排小图。
重开会话后，首屏与后续历史分页都沿用设备缓存的工具图片。
组折叠时显示最近三张和“+N”，展开后按工具显示；窄屏只显示最后一张。点击可浏览同组全部图片，
用左右按钮或方向键切换、Home/End 跳首尾、点击图片放大或还原、放大后拖动，Ctrl+滚轮调整缩放。
桌面以半透明深色遮罩覆盖窗口，图片浮在对话上；点击图片以外的遮罩直接关闭，拖动松手不会误关。右上关闭或 Esc 返回。

桌面在已完成或刚自动折叠的过程组中，首次点击工具图片即可打开原图。查看图片时，过程展开不会关闭查看器。

设备设置的“隐私 → 在对话里显示 AI 读取的图片”默认开启。关闭后不再保存、传输或显示工具图片，
不影响模型读取图片。原图保存在会话设备，按需加载；单张上限 8MiB，设备图片内容缓存上限 512MiB，
30 天未使用失效，既有缓存定期清理。旧历史仅有文件路径时，第一次打开取的是当前文件；源文件已删除、
缓存已清理、格式不支持或上游没保留图片时不能恢复。Codex 已截成文字的大 MCP 结果不能补回。

Images returned by Read, MCP, browser and Computer Use tools appear beside the tool summary.
After reopening a conversation, both the first screen and later history pages use cached tool images from the session device.
Collapsed groups show the latest three thumbnails and “+N”; expanded groups show each tool’s images.
Narrow screens show the last image. Click to browse the whole group, use arrows or Home/End to navigate,
click to zoom, drag while zoomed, and Ctrl+scroll to adjust zoom. Close with the top-right button or Escape;
The desktop viewer floats over a dark translucent backdrop. Clicking that backdrop closes immediately;
clicking the image or releasing a drag does not close it.

On desktop, the first click opens the original image even in a completed or automatically folded process group. Expanding the process does not close the viewer.

**Device settings → Privacy → Show images read by AI in conversations** is on by default. Turning it off
stops saving, transferring and displaying tool images without changing what the model receives.
Originals load on demand from the session device: up to 8MiB each, within a 512MiB image-content cache,
expiring after 30 days without use. Existing cached data is cleaned periodically. Old history containing
only a path reads the current file on first view. Deleted files, evicted images and media omitted by the
harness cannot be recovered; this includes large Codex MCP results already truncated to text.


建议卡在桌面和手机的对话、看板及建议列表中默认只展示标题与背景首句摘要；没有背景时取任务首句。对话和建议列表里点击“展开简报”查看完整背景和任务，点击“收起简报”返回摘要。经理看板的建议卡和决策卡一样只有一个卡头（短编号如 `S-315bc783` 加标题，完整编号在悬停提示里），展开后依次是来源会话、设备、目录与创建时间一行小字，背景和任务两段（长的点“展开全文”），最后是操作区。“开始”在操作区，“编辑后开始”和“忽略”在操作区行尾的“⋯”里，展开不会执行任务。

Suggestion cards in desktop and phone conversations, boards and suggestion lists show the title and the first sentence of the background by default, falling back to the task when there is no background. In conversations and suggestion lists, Show full brief reveals the complete background and task; Show less restores the summary. On a manager board a suggestion card has a single header like a decision card (a short ID such as `S-315bc783` plus the title; hover for the full ID). Expanding it shows one small line with the source session, device, folder and age, then the Background and Task sections (Show all for long ones), then the actions. Start is in the action area; Edit first and Dismiss are under ⋯ at its end. Expanding never starts work.

提卡时，背景第一句写清问题及值得处理的理由；这是用户看到的卡片摘要。简报只写该任务的背景、目标与约束，不重复通用工作规矩。

When proposing a card, make the first background sentence explain the problem and why it is worth addressing. This is the visible summary. Keep the brief specific to the task’s context, goal and constraints; omit generic working rules.
