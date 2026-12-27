//! Independent live-window time logger models.

use sqlx::FromRow;

#[derive(Debug, Clone, FromRow)]
pub struct LiveLogConfigDbModel {
    pub streamer_id: String,
    pub enabled: bool,
    pub online_poll_windows: Option<String>,
    pub online_fallback_interval_secs: i64,
    pub offline_poll_interval_secs: i64,
    pub notify_enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, FromRow)]
pub struct LiveLogSessionDbModel {
    pub id: String,
    pub streamer_id: String,
    pub online_at: i64,
    pub offline_at: Option<i64>,
    pub duration_secs: Option<i64>,
    pub created_at: i64,
}
