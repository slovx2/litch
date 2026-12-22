// issue 第二版的表：归属与相关（issue_members）、时间线（issue_events）、列表索引（issue_state）、
// 关于某个 X-n 的投递（issue_deliveries），以及迁移后待发的一次性事件（issue_v2_pending）。
// issue_state 可从权威事实重建；其中累计的用户参与状态需要保留。
export const MANAGER_ISSUE_V2_TABLES = `
CREATE TABLE issue_members(
  manager_id TEXT NOT NULL, object_id TEXT NOT NULL, issue_id TEXT NOT NULL, role TEXT NOT NULL,
  at INTEGER NOT NULL, by TEXT NOT NULL, PRIMARY KEY(manager_id, object_id, issue_id)
);
CREATE UNIQUE INDEX issue_members_owner ON issue_members(manager_id, object_id) WHERE role IN ('owner','none');
CREATE INDEX issue_members_issue ON issue_members(manager_id, issue_id, role);
CREATE TABLE issue_events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, manager_id TEXT NOT NULL, issue_id TEXT NOT NULL,
  object_id TEXT, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, body TEXT NOT NULL,
  migrated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX issue_events_issue ON issue_events(manager_id, issue_id, seq);
CREATE INDEX issue_events_object ON issue_events(manager_id, object_id, seq);
CREATE TABLE issue_state(
  manager_id TEXT NOT NULL, issue_id TEXT NOT NULL, num INTEGER NOT NULL,
  base TEXT NOT NULL, why TEXT, since INTEGER, rank INTEGER,
  last_activity INTEGER NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER, outcome TEXT,
  needs_owned INTEGER NOT NULL, needs_related INTEGER NOT NULL,
  sources TEXT NOT NULL, untriaged INTEGER NOT NULL, summary_stale INTEGER NOT NULL,
  latest_seq INTEGER, search_text TEXT NOT NULL, head TEXT NOT NULL,
  PRIMARY KEY(manager_id, issue_id)
);
CREATE INDEX issue_state_open ON issue_state(manager_id, base, rank, since DESC, num);
CREATE INDEX issue_state_ended ON issue_state(manager_id, ended_at DESC, num) WHERE base='ended';
CREATE INDEX issue_state_activity ON issue_state(manager_id, last_activity);
CREATE TABLE issue_deliveries(
  delivery_id TEXT NOT NULL, manager_id TEXT NOT NULL, issue_id TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(delivery_id, issue_id)
);
CREATE INDEX issue_deliveries_issue ON issue_deliveries(manager_id, issue_id);
CREATE TABLE issue_v2_pending(manager_id TEXT PRIMARY KEY, body TEXT NOT NULL);
`

// 原文不进导出文件；归纳去处随保留期内的消息一起存放。聊天表的时间为毫秒。
export const MANAGER_ISSUE_CHAT_TABLES = `
ALTER TABLE issue_state ADD COLUMN user_involved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issue_state ADD COLUMN user_involved_at INTEGER;
CREATE INDEX issue_state_external ON issue_state(manager_id, base)
  WHERE user_involved=0 AND sources<>'' AND base NOT IN ('waiting','ended');
CREATE INDEX issue_events_issue_time ON issue_events(manager_id, issue_id, at, seq);
CREATE INDEX issue_events_object_time ON issue_events(manager_id, object_id, at, seq);
CREATE TABLE manager_chat_messages(
  manager_id TEXT NOT NULL, id TEXT NOT NULL, num INTEGER NOT NULL,
  thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  client_message_id TEXT, at INTEGER NOT NULL, text TEXT NOT NULL, original_length INTEGER,
  attachments INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', skip_reason TEXT,
  reminded_at INTEGER, targets TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(manager_id,id),
  UNIQUE(manager_id,thread_id,turn_id,ordinal)
);
CREATE INDEX manager_chat_thread ON manager_chat_messages(manager_id,thread_id,num);
CREATE INDEX manager_chat_pending ON manager_chat_messages(manager_id,status,at,num);
CREATE INDEX manager_chat_expiration ON manager_chat_messages(at);
CREATE TABLE manager_chat_pending_items(
  manager_id TEXT NOT NULL, object_id TEXT NOT NULL, PRIMARY KEY(manager_id,object_id)
);
`

export const MANAGER_ISSUE_ORIGIN_TABLES = `
ALTER TABLE issue_state ADD COLUMN origin TEXT NOT NULL DEFAULT 'other';
CREATE INDEX issue_state_origin ON issue_state(manager_id, base, origin);
`
