# Scheduled tasks

A scheduled task sends a prompt to a harness on a schedule. Tasks live **on the device** and the device
service runs them, so they run even when Litch is closed or disconnected (but not while the device
itself is off; it does not start up for them). Remote devices need adapter 0.11.0 or later.

In the UI: sidebar → **Scheduled tasks** (tasks grouped by device, New task, details with past runs);
or a session's menu → "Schedule a task for this session". `scripts/litch open tasks` opens the page.
The Android app can manage them too. 桌面列表每台设备一张表，表头写“下次 / 上次”两列（窄窗口只留“上次”）；有未读运行时，标题旁和对应任务行上显示数字徽标。

## Commands

Exact flags: `scripts/litch tasks --help`.

- `scripts/litch tasks list` lists tasks (all devices, or one) with schedule, next and last run, state.
- `scripts/litch tasks create` creates one. It needs a device, a name, a prompt, a schedule and what
  happens when it fires (below). It can be created paused.
- `scripts/litch tasks update` changes name, prompt, schedule, time zone or the new-session options
  (including `--worktree on|off`).
  The harness and the "new session vs. continue a session" choice cannot be changed after creation:
  create a new task instead (and delete the old one, after asking).
- `scripts/litch tasks pause` / `scripts/litch tasks resume` stop and restart firing on schedule.
- `scripts/litch tasks run` runs a task now (not if a run of it is already going or queued).
- `scripts/litch tasks delete` deletes a task. **Irreversible: ask first**; the user then confirms in Litch. A run in progress is not
  interrupted, and sessions it created are kept.

## Fields

- **Name** (up to 120 characters) and **prompt** (the message sent each time).
- **Schedule**, one of: once at a date and time; every N minutes (at least 5); every N hours at minute
  M (optionally only on some weekdays); daily at a time; weekdays at a time; weekly on some days at a
  time; monthly on day D at a time (on the last day for months without day D).
- **Time zone**: an IANA name such as `Europe/Berlin`; the default is the **device's** time zone, not
  this computer's. Mention it when the device is in another zone.
- **When it fires**, one of:
  - start a **new session** each time: harness, project (or working folder), model, reasoning effort,
    permissions, and optionally **Run in a new worktree each time** (`--worktree` on create,
    `--worktree on|off` on update): each run gets its own git worktree and branch cut from the default
    branch of the folder's repository, and the session works there, so the project folder is left alone.
    Only offered when the device supports worktrees and the folder is in a git repository. If the
    worktree cannot be made, that run fails instead of running in the folder. The worktrees follow the
    usual rules (`sessions-and-projects.md`): archiving the run's session removes the folder
    if nothing in it changed, and the branch stays;
  - **continue an existing session**: the prompt is sent into that session each time. Desktop and phone
    offer unarchived conversations, sub-sessions, managers and work lines, with searchable type labels.
    桌面和手机都可选择普通对话、子会话、经理或工作线；候选显示类型并支持按类型搜索，已归档会话不列出。
- **Start paused**.

## Rules worth telling the user

- Missed times while the device/service is unavailable are merged into one run when possible.
  Re-enabling the global Run on schedule switch skips recurring times missed while it was off;
  a one-time task still runs once.
- A run is limited to 2 hours. A failed run does not pause the task; a task whose target session is
  gone is paused.
- Existing targets use the same session-resume path regardless of type. The task pauses when the
  harness reports that the target is missing or archived. If the session is changing or temporarily
  unavailable, the run history records the error and recurring tasks keep their next scheduled run.
  引擎明确报告目标会话不存在或已归档时，任务才会暂停。会话正在变更或暂时不可用时，运行记录会保留失败原因，周期任务仍按下个时间点运行。
- Approvals and questions in a task's turn wait for a person: the session shows "waiting for you" in the
  session list on the desktop and phone, opening it shows the approval, and the desktop shows a system
  notification. Unanswered after `tasks.approvalTimeoutMinutes` (default 30), the device declines them
  (questions are skipped) and the run history says which ones and when.
- At most 200 tasks per device. Runs at once per device are limited by `tasks.maxConcurrent` (default
  2); `tasks.enabled` switches all schedules on the device off and on (`device-settings.md`).
- Long sessions can be continued or recovered without discarding existing history.
- Failed notifications include the task, time and cause. Clicking one opens the task details and run history. A failure with no recorded turn start is shown explicitly on desktop and phone; it does not mean the target session produced a failed turn.
- Failed runs always show a system notification on the desktop; successful ones only when the user
  turns that on: `scripts/litch notify task-success` (`appearance-and-preferences.md`).
- Models in sessions that expose the device’s scheduled-task tools can manage tasks through their
  `litch_tasks` tools; a task created that way continues the session it was created from by default.

## Common problems

定时任务不再有已存账号的登录事先授权。完全访问任务遇到网页登录会立即返回“需要用户登录”，Agent 可以继续已授权的 API 等路径；其他权限模式保留手动登录卡及 30 分钟超时。浏览器操作仍需要有桌面执行端连接。

A task does not fire: read it with tasks list, check its time zone, state, device connection and
`scripts/litch settings get <device> tasks.enabled`. The device must be awake; the desktop need not
be open. A queued run waits for a concurrency slot. Notifications are separate from execution; see
`appearance-and-preferences.md`.
