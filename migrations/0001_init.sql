-- 1. 仓库与飞书群聊绑定关系（一仓库一群聊，一群聊多仓库）
CREATE TABLE IF NOT EXISTS bindings (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  repo_host TEXT NOT NULL,
  repo_full_name TEXT NOT NULL,
  repo_display_name TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  webhook_secret TEXT NOT NULL,
  created_by_open_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(provider, repo_host, repo_full_name)
);

CREATE INDEX IF NOT EXISTS idx_bindings_chat_id ON bindings(chat_id);

-- 2. 飞书消息去重表（不做自动清理）
CREATE TABLE IF NOT EXISTS processed_events (
  message_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
