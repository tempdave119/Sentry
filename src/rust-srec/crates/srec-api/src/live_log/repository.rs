//! SQLite access for the independent live-window time logger.

use sqlx::SqlitePool;

use crate::database::models::{LiveLogConfigDbModel, LiveLogSessionDbModel};

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LiveLogSummaryRow {
    pub week_secs: i64,
    pub month_secs: i64,
    pub active_count: i64,
}

#[derive(Clone)]
pub struct LiveLogRepository {
    pool: SqlitePool,
}

impl LiveLogRepository {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn configs(&self) -> Result<Vec<LiveLogConfigDbModel>, sqlx::Error> {
        sqlx::query_as(
            "SELECT streamer_id, enabled, online_poll_windows, \
             online_fallback_interval_secs, offline_poll_interval_secs, \
             notify_enabled, created_at, updated_at FROM live_log_configs",
        )
        .fetch_all(&self.pool)
        .await
    }

    pub async fn upsert_config(
        &self,
        config: &LiveLogConfigDbModel,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO live_log_configs \
             (streamer_id, enabled, online_poll_windows, online_fallback_interval_secs, \
              offline_poll_interval_secs, notify_enabled, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(streamer_id) DO UPDATE SET \
               enabled = excluded.enabled, \
               online_poll_windows = excluded.online_poll_windows, \
               online_fallback_interval_secs = excluded.online_fallback_interval_secs, \
               offline_poll_interval_secs = excluded.offline_poll_interval_secs, \
               notify_enabled = excluded.notify_enabled, \
               updated_at = excluded.updated_at",
        )
        .bind(&config.streamer_id)
        .bind(config.enabled)
        .bind(&config.online_poll_windows)
        .bind(config.online_fallback_interval_secs)
        .bind(config.offline_poll_interval_secs)
        .bind(config.notify_enabled)
        .bind(config.created_at)
        .bind(config.updated_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn open_sessions(&self) -> Result<Vec<LiveLogSessionDbModel>, sqlx::Error> {
        sqlx::query_as(
            "SELECT id, streamer_id, online_at, offline_at, duration_secs, created_at \
             FROM live_log_sessions WHERE offline_at IS NULL",
        )
        .fetch_all(&self.pool)
        .await
    }

    pub async fn start_session(
        &self,
        id: &str,
        streamer_id: &str,
        online_at: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO live_log_sessions (id, streamer_id, online_at, offline_at, duration_secs, created_at) \
             VALUES (?, ?, ?, NULL, NULL, ?)",
        )
        .bind(id)
        .bind(streamer_id)
        .bind(online_at)
        .bind(online_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn end_session(
        &self,
        id: &str,
        offline_at: i64,
        duration_secs: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE live_log_sessions SET offline_at = ?, duration_secs = ? \
             WHERE id = ? AND offline_at IS NULL",
        )
        .bind(offline_at)
        .bind(duration_secs)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn sessions(
        &self,
        streamer_id: Option<&str>,
        from_ms: Option<i64>,
        to_ms: Option<i64>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<LiveLogSessionDbModel>, sqlx::Error> {
        sqlx::query_as(
            "SELECT id, streamer_id, online_at, offline_at, duration_secs, created_at \
             FROM live_log_sessions \
             WHERE (? IS NULL OR streamer_id = ?) \
               AND (? IS NULL OR online_at >= ?) \
               AND (? IS NULL OR online_at <= ?) \
             ORDER BY online_at DESC LIMIT ? OFFSET ?",
        )
        .bind(streamer_id)
        .bind(streamer_id)
        .bind(from_ms)
        .bind(from_ms)
        .bind(to_ms)
        .bind(to_ms)
        .bind(limit)
        .bind(offset)
        .fetch_all(&self.pool)
        .await
    }

    pub async fn summary(
        &self,
        streamer_id: Option<&str>,
        week_start_ms: i64,
        month_start_ms: i64,
        now_ms: i64,
    ) -> Result<LiveLogSummaryRow, sqlx::Error> {
        sqlx::query_as(
            "SELECT \
               COALESCE(SUM(MAX(0, (MIN(COALESCE(offline_at, ?), ?) - MAX(online_at, ?)) / 1000)), 0) AS week_secs, \
               COALESCE(SUM(MAX(0, (MIN(COALESCE(offline_at, ?), ?) - MAX(online_at, ?)) / 1000)), 0) AS month_secs, \
               COALESCE(SUM(CASE WHEN offline_at IS NULL THEN 1 ELSE 0 END), 0) AS active_count \
             FROM live_log_sessions \
             WHERE (? IS NULL OR streamer_id = ?) \
               AND online_at < ? \
               AND (offline_at IS NULL OR offline_at >= ?)",
        )
        .bind(now_ms)
        .bind(now_ms)
        .bind(week_start_ms)
        .bind(now_ms)
        .bind(now_ms)
        .bind(month_start_ms)
        .bind(streamer_id)
        .bind(streamer_id)
        .bind(now_ms)
        .bind(month_start_ms)
        .fetch_one(&self.pool)
        .await
    }
}
