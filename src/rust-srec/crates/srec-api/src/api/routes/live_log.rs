//! Routes for the independent live-window time logger.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{FromRef, State},
    routing::{get, put},
};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};

use crate::api::error::{ApiError, ApiResult};
use crate::api::extract::{ApiJson, ApiPath, ApiQuery};
use crate::api::server::AppState;
use crate::database::models::LiveLogConfigDbModel;
use crate::database::repositories::streamer::StreamerRepository;
use crate::live_log::local_period_starts;
use srec_core::domain::value_objects::{MIN_POLL_INTERVAL_SECS, PollSchedule};

#[derive(Clone)]
pub struct LiveLogRouteState {
    repo: crate::live_log::repository::LiveLogRepository,
    streamer_repository: Arc<dyn StreamerRepository>,
}

impl FromRef<AppState> for LiveLogRouteState {
    fn from_ref(state: &AppState) -> Self {
        Self {
            repo: state.live_log_repository.clone(),
            streamer_repository: state.streamer_repository.clone(),
        }
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/configs", get(list_configs))
        .route("/configs/{streamer_id}", put(upsert_config))
        .route("/sessions", get(list_sessions))
        .route("/summary", get(get_summary))
}

fn default_online_fallback() -> i64 {
    900
}

fn default_offline_interval() -> i64 {
    900
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct LiveLogConfigRequest {
    pub enabled: bool,
    #[serde(default)]
    pub online_poll_windows: Option<String>,
    #[serde(default = "default_online_fallback")]
    pub online_fallback_interval_secs: i64,
    #[serde(default = "default_offline_interval")]
    pub offline_poll_interval_secs: i64,
    #[serde(default = "default_true")]
    pub notify_enabled: bool,
}

#[derive(Debug, Serialize)]
pub struct LiveLogConfigResponse {
    pub streamer_id: String,
    pub streamer_name: String,
    pub enabled: bool,
    pub online_poll_windows: Option<String>,
    pub online_fallback_interval_secs: i64,
    pub offline_poll_interval_secs: i64,
    pub notify_enabled: bool,
}

#[derive(Debug, Serialize)]
pub struct LiveLogSessionResponse {
    pub id: String,
    pub streamer_id: String,
    pub streamer_name: String,
    pub online_at: i64,
    pub offline_at: Option<i64>,
    pub duration_secs: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ListSessionsQuery {
    pub streamer_id: Option<String>,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default)]
    pub offset: i64,
}

fn default_limit() -> i64 {
    100
}

#[derive(Debug, Deserialize)]
pub struct SummaryQuery {
    pub streamer_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SummaryResponse {
    pub week_secs: i64,
    pub month_secs: i64,
    pub active_count: i64,
}

async fn list_configs(State(state): State<LiveLogRouteState>) -> ApiResult<Json<Vec<LiveLogConfigResponse>>> {
    let configs = state.repo.configs().await.map_err(|e| ApiError::internal(e.to_string()))?;
    let mut names = std::collections::HashMap::new();
    if let Ok(streamers) = state.streamer_repository.list_streamers().await {
        for streamer in streamers {
            names.insert(streamer.id, streamer.name);
        }
    }
    let result = configs
        .into_iter()
        .map(|config| LiveLogConfigResponse {
            streamer_name: names
                .get(&config.streamer_id)
                .cloned()
                .unwrap_or_else(|| config.streamer_id.clone()),
            streamer_id: config.streamer_id,
            enabled: config.enabled,
            online_poll_windows: config.online_poll_windows,
            online_fallback_interval_secs: config.online_fallback_interval_secs,
            offline_poll_interval_secs: config.offline_poll_interval_secs,
            notify_enabled: config.notify_enabled,
        })
        .collect();
    Ok(Json(result))
}

async fn upsert_config(
    State(state): State<LiveLogRouteState>,
    ApiPath(streamer_id): ApiPath<String>,
    ApiJson(req): ApiJson<LiveLogConfigRequest>,
) -> ApiResult<Json<LiveLogConfigResponse>> {
    if req.online_fallback_interval_secs < i64::from(MIN_POLL_INTERVAL_SECS) {
        return Err(ApiError::validation(
            "online_fallback_interval_secs must be at least 60",
        ));
    }
    if req.offline_poll_interval_secs < i64::from(MIN_POLL_INTERVAL_SECS) {
        return Err(ApiError::validation(
            "offline_poll_interval_secs must be at least 60",
        ));
    }
    if let Some(windows) = req.online_poll_windows.as_deref().filter(|w| !w.trim().is_empty())
        && let Err(error) = PollSchedule::from_compact_str(windows)
    {
        return Err(ApiError::validation(format!("online_poll_windows: {error}")));
    }
    let streamer = state
        .streamer_repository
        .get_streamer(&streamer_id)
        .await
        .map_err(|_| ApiError::not_found("Streamer not found"))?;
    let now_ms = Timestamp::now().as_millisecond();
    let config = LiveLogConfigDbModel {
        streamer_id: streamer_id.clone(),
        enabled: req.enabled,
        online_poll_windows: req.online_poll_windows,
        online_fallback_interval_secs: req.online_fallback_interval_secs,
        offline_poll_interval_secs: req.offline_poll_interval_secs,
        notify_enabled: req.notify_enabled,
        created_at: now_ms,
        updated_at: now_ms,
    };
    state
        .repo
        .upsert_config(&config)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(Json(LiveLogConfigResponse {
        streamer_name: streamer.name,
        streamer_id: config.streamer_id,
        enabled: config.enabled,
        online_poll_windows: config.online_poll_windows,
        online_fallback_interval_secs: config.online_fallback_interval_secs,
        offline_poll_interval_secs: config.offline_poll_interval_secs,
        notify_enabled: config.notify_enabled,
    }))
}

async fn list_sessions(
    State(state): State<LiveLogRouteState>,
    ApiQuery(query): ApiQuery<ListSessionsQuery>,
) -> ApiResult<Json<Vec<LiveLogSessionResponse>>> {
    let limit = query.limit.clamp(1, 500);
    let offset = query.offset.max(0);
    let rows = state
        .repo
        .sessions(
            query.streamer_id.as_deref(),
            query.from_ms,
            query.to_ms,
            limit,
            offset,
        )
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut names = std::collections::HashMap::new();
    if let Ok(streamers) = state.streamer_repository.list_streamers().await {
        for streamer in streamers {
            names.insert(streamer.id, streamer.name);
        }
    }
    let now_ms = Timestamp::now().as_millisecond();
    let result = rows
        .into_iter()
        .map(|row| LiveLogSessionResponse {
            streamer_name: names
                .get(&row.streamer_id)
                .cloned()
                .unwrap_or_else(|| row.streamer_id.clone()),
            id: row.id,
            streamer_id: row.streamer_id,
            online_at: row.online_at,
            offline_at: row.offline_at,
            duration_secs: row
                .duration_secs
                .unwrap_or_else(|| (now_ms - row.online_at).max(0) / 1000),
        })
        .collect();
    Ok(Json(result))
}

async fn get_summary(
    State(state): State<LiveLogRouteState>,
    ApiQuery(query): ApiQuery<SummaryQuery>,
) -> ApiResult<Json<SummaryResponse>> {
    let now = Timestamp::now();
    let now_ms = now.as_millisecond();
    let (week_start_ms, month_start_ms) = local_period_starts(now);
    let row = state
        .repo
        .summary(
            query.streamer_id.as_deref(),
            week_start_ms,
            month_start_ms,
            now_ms,
        )
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(Json(SummaryResponse {
        week_secs: row.week_secs,
        month_secs: row.month_secs,
        active_count: row.active_count,
    }))
}
