-- Sentry: independent live-window time logger (no recording, no live-watchdog).
CREATE TABLE IF NOT EXISTS live_log_configs (
    streamer_id TEXT PRIMARY KEY NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 0,
    online_poll_windows TEXT,
    online_fallback_interval_secs INTEGER NOT NULL DEFAULT 900,
    offline_poll_interval_secs INTEGER NOT NULL DEFAULT 900,
    notify_enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS live_log_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    streamer_id TEXT NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
    online_at INTEGER NOT NULL,
    offline_at INTEGER,
    duration_secs INTEGER,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_live_log_sessions_streamer_online
    ON live_log_sessions (streamer_id, online_at DESC);
CREATE INDEX IF NOT EXISTS idx_live_log_sessions_online
    ON live_log_sessions (online_at DESC);
