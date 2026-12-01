ALTER TABLE chat_sessions ADD COLUMN is_pinned boolean NOT NULL DEFAULT false;

CREATE INDEX ix_chat_sessions_user_pinned ON chat_sessions (user_id, is_pinned DESC, updated_at DESC, id DESC);
