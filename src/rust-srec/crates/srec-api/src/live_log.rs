//! Independent live-window time logger.
//!
//! Records online/offline timestamps for streamers enabled in `live_log_configs`
//! without starting the recording FSM, downloaders, or danmu collectors.

pub mod repository;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use jiff::Timestamp;
use jiff::civil::{Date, Weekday};
use jiff::tz::TimeZone;
use srec_core::domain::credential::{
    CredentialOwner, CredentialSelection, ResolvedCredentialPolicy,
};
use srec_core::domain::value_objects::{MIN_POLL_INTERVAL_SECS, PollSchedule};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};
use uuid::Uuid;

use crate::config::ConfigService;
use crate::credentials::{
    CredentialExecutionService, CredentialSnapshot, Extracted, OperationDeadline, PlatformAdmission,
    managed_authentication_extras,
};
use crate::database::models::LiveLogConfigDbModel;
use crate::database::repositories::streamer::StreamerRepository;
use crate::database::repositories::{SqlxConfigRepository, SqlxStreamerRepository};
use crate::monitor::{CheckContext, LiveStatus, StreamDetector};
use crate::notification::{NotificationEvent, NotificationService};
use crate::streamer::StreamerMetadata;

use repository::LiveLogRepository;

const TICK: Duration = Duration::from_secs(1);
const OFFLINE_CONFIRM_INTERVAL_MS: i64 = 20_000;
const OFFLINE_CONFIRM_CHECKS: u32 = 2;
const MAX_IN_FLIGHT_PROBES: usize = 8;
const PROBE_DEADLINE: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PhaseKind {
    WaitingOnline,
    WaitingOffline,
    ConfirmingOffline,
}

#[derive(Debug, Clone)]
struct Phase {
    kind: PhaseKind,
    generation: u64,
    next_check_ms: i64,
    session_id: Option<String>,
    online_at_ms: Option<i64>,
    confirm_remaining: u32,
}

pub struct LiveLogService {
    repo: LiveLogRepository,
    detector: Arc<StreamDetector>,
    notification: Arc<NotificationService>,
    streamer_repository: Arc<dyn StreamerRepository>,
    config_service: Arc<ConfigService<SqlxConfigRepository, SqlxStreamerRepository>>,
    platform_admission: Arc<PlatformAdmission>,
    credential_execution: Arc<CredentialExecutionService>,
}

impl LiveLogService {
    pub fn new(
        repo: LiveLogRepository,
        notification: Arc<NotificationService>,
        streamer_repository: Arc<dyn StreamerRepository>,
        config_service: Arc<ConfigService<SqlxConfigRepository, SqlxStreamerRepository>>,
        platform_admission: Arc<PlatformAdmission>,
        credential_execution: Arc<CredentialExecutionService>,
    ) -> Self {
        Self {
            repo,
            detector: Arc::new(StreamDetector::with_http_config(Duration::from_secs(15), 16)),
            notification,
            streamer_repository,
            config_service,
            platform_admission,
            credential_execution,
        }
    }

    /// Run the independent polling loop until cancelled.
    pub async fn run(&self, cancel: CancellationToken) {
        let mut configs: HashMap<String, LiveLogConfigDbModel> = HashMap::new();
        let mut states: HashMap<String, Phase> = HashMap::new();
        let mut tasks: JoinSet<(String, u64, bool)> = JoinSet::new();
        let mut in_flight: HashSet<String> = HashSet::new();

        if let Err(error) = self.restore_states(&mut configs, &mut states).await {
            warn!(%error, "Live Hours: failed to restore initial state");
        }
        info!(streamers = states.len(), "Live Hours: polling started");

        loop {
            if cancel.is_cancelled() {
                break;
            }
            let now_ms = Timestamp::now().as_millisecond();
            if let Err(error) = self.sync_configs(&mut configs, &mut states, now_ms).await {
                warn!(%error, "Live Hours: failed to reload configs");
            }

            let mut earliest: Option<i64> = None;
            let mut deferred: Vec<(String, Phase)> = Vec::new();
            for (streamer_id, phase) in &states {
                let Some(config) = configs.get(streamer_id) else {
                    continue;
                };
                if phase.next_check_ms <= now_ms
                    && !in_flight.contains(streamer_id)
                    && tasks.len() < MAX_IN_FLIGHT_PROBES
                {
                    let Some(streamer) = self
                        .streamer_repository
                        .get_streamer(streamer_id)
                        .await
                        .ok()
                        .map(|model| StreamerMetadata::from_db_model(&model))
                    else {
                        warn!(%streamer_id, "Live Hours: streamer lookup failed");
                        deferred.push((
                            streamer_id.clone(),
                            Phase {
                                next_check_ms: now_ms + online_delay_ms(config, now_ms),
                                generation: phase.generation.wrapping_add(1),
                                ..phase.clone()
                            },
                        ));
                        continue;
                    };
                    let detector = Arc::clone(&self.detector);
                    let config_service = Arc::clone(&self.config_service);
                    let admission = Arc::clone(&self.platform_admission);
                    let execution = Arc::clone(&self.credential_execution);
                    let generation = phase.generation;
                    let id = streamer_id.clone();
                    in_flight.insert(id.clone());
                    debug!(%streamer_id, phase = ?phase.kind, "Live Hours: probing");
                    tasks.spawn(async move {
                        let live = probe_live(
                            detector,
                            streamer,
                            config_service,
                            admission,
                            execution,
                        )
                        .await;
                        (id, generation, live)
                    });
                }
                earliest = Some(
                    earliest.map_or(phase.next_check_ms, |v: i64| v.min(phase.next_check_ms)),
                );
            }
            for (streamer_id, phase) in deferred {
                states.insert(streamer_id, phase);
            }

            let wake_ms = earliest
                .map(|due| (due - now_ms).clamp(50, TICK.as_millis() as i64) as u64)
                .unwrap_or(TICK.as_millis() as u64);
            let wake = tokio::time::sleep(Duration::from_millis(wake_ms));

            tokio::select! {
                biased;
                _ = cancel.cancelled() => break,
                joined = tasks.join_next(), if !tasks.is_empty() => {
                    match joined {
                        Some(Ok((streamer_id, generation, live))) => {
                            in_flight.remove(&streamer_id);
                            let now_ms = Timestamp::now().as_millisecond();
                            if let Err(error) = self
                                .handle_probe_result(&mut states, &configs, &streamer_id, generation, live, now_ms)
                                .await
                            {
                                warn!(%streamer_id, %error, "Live Hours: failed to commit probe result");
                            }
                        }
                        Some(Err(error)) => {
                            warn!(%error, "Live Hours: probe task failed");
                            // A panicked task has no streamer ID on its JoinError;
                            // clear in-flight markers and invalidate stale results.
                            in_flight.clear();
                            for phase in states.values_mut() {
                                phase.generation = phase.generation.wrapping_add(1);
                            }
                        }
                        None => {}
                    }
                }
                _ = wake => {}
            }
        }
        tasks.abort_all();
    }

    async fn restore_states(
        &self,
        configs: &mut HashMap<String, LiveLogConfigDbModel>,
        states: &mut HashMap<String, Phase>,
    ) -> Result<(), String> {
        let now_ms = Timestamp::now().as_millisecond();
        let rows = self.repo.configs().await.map_err(|e| e.to_string())?;
        for config in rows.into_iter().filter(|c| c.enabled) {
            states.insert(
                config.streamer_id.clone(),
                Phase {
                    kind: PhaseKind::WaitingOnline,
                    generation: 0,
                    next_check_ms: now_ms,
                    session_id: None,
                    online_at_ms: None,
                    confirm_remaining: 0,
                },
            );
            configs.insert(config.streamer_id.clone(), config);
        }
        let open = self.repo.open_sessions().await.map_err(|e| e.to_string())?;
        for session in open {
            let Some(config) = configs.get(&session.streamer_id) else {
                continue;
            };
            states.insert(
                session.streamer_id.clone(),
                Phase {
                    kind: PhaseKind::WaitingOffline,
                    generation: 0,
                    next_check_ms: now_ms + offline_delay_ms(config),
                    session_id: Some(session.id),
                    online_at_ms: Some(session.online_at),
                    confirm_remaining: 0,
                },
            );
        }
        Ok(())
    }

    async fn sync_configs(
        &self,
        configs: &mut HashMap<String, LiveLogConfigDbModel>,
        states: &mut HashMap<String, Phase>,
        now_ms: i64,
    ) -> Result<(), String> {
        let rows = self.repo.configs().await.map_err(|e| e.to_string())?;
        let enabled: HashMap<String, LiveLogConfigDbModel> = rows
            .into_iter()
            .filter(|c| c.enabled)
            .map(|c| (c.streamer_id.clone(), c))
            .collect();
        states.retain(|id, _| enabled.contains_key(id));
        for (id, config) in enabled {
            if !states.contains_key(&id) {
                states.insert(
                    id.clone(),
                    Phase {
                        kind: PhaseKind::WaitingOnline,
                        generation: 0,
                        next_check_ms: now_ms,
                        session_id: None,
                        online_at_ms: None,
                        confirm_remaining: 0,
                    },
                );
            }
            configs.insert(id, config);
        }
        Ok(())
    }

    async fn handle_probe_result(
        &self,
        states: &mut HashMap<String, Phase>,
        configs: &HashMap<String, LiveLogConfigDbModel>,
        streamer_id: &str,
        generation: u64,
        live: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        let Some(phase) = states.get(streamer_id) else {
            return Ok(());
        };
        if phase.generation != generation {
            return Ok(());
        }
        let phase = phase.clone();
        let Some(config) = configs.get(streamer_id) else {
            states.remove(streamer_id);
            return Ok(());
        };

        match phase.kind {
            PhaseKind::WaitingOnline => {
                if live {
                    let id = Uuid::new_v4().to_string();
                    self.repo
                        .start_session(&id, streamer_id, now_ms)
                        .await
                        .map_err(|e| e.to_string())?;
                    if config.notify_enabled {
                        self.notify_started(streamer_id, now_ms).await;
                    }
                    states.insert(
                        streamer_id.to_owned(),
                        Phase {
                            kind: PhaseKind::WaitingOffline,
                            generation: phase.generation.wrapping_add(1),
                            next_check_ms: now_ms + offline_delay_ms(config),
                            session_id: Some(id),
                            online_at_ms: Some(now_ms),
                            confirm_remaining: 0,
                        },
                    );
                } else {
                    states.insert(
                        streamer_id.to_owned(),
                        Phase {
                            next_check_ms: now_ms + online_delay_ms(config, now_ms),
                            generation: phase.generation.wrapping_add(1),
                            ..phase
                        },
                    );
                }
            }
            PhaseKind::WaitingOffline => {
                let next = if live {
                    Phase {
                        next_check_ms: now_ms + offline_delay_ms(config),
                        generation: phase.generation.wrapping_add(1),
                        ..phase
                    }
                } else {
                    Phase {
                        kind: PhaseKind::ConfirmingOffline,
                        next_check_ms: now_ms + OFFLINE_CONFIRM_INTERVAL_MS,
                        confirm_remaining: OFFLINE_CONFIRM_CHECKS,
                        generation: phase.generation.wrapping_add(1),
                        ..phase
                    }
                };
                states.insert(streamer_id.to_owned(), next);
            }
            PhaseKind::ConfirmingOffline => {
                if live {
                    states.insert(
                        streamer_id.to_owned(),
                        Phase {
                            kind: PhaseKind::WaitingOffline,
                            next_check_ms: now_ms + offline_delay_ms(config),
                            confirm_remaining: 0,
                            generation: phase.generation.wrapping_add(1),
                            ..phase
                        },
                    );
                    return Ok(());
                }
                if phase.confirm_remaining > 1 {
                    states.insert(
                        streamer_id.to_owned(),
                        Phase {
                            next_check_ms: now_ms + OFFLINE_CONFIRM_INTERVAL_MS,
                            confirm_remaining: phase.confirm_remaining - 1,
                            generation: phase.generation.wrapping_add(1),
                            ..phase
                        },
                    );
                    return Ok(());
                }
                if let Some(session_id) = phase.session_id.as_deref() {
                    let duration_secs = phase
                        .online_at_ms
                        .map(|start| ((now_ms - start).max(0) / 1000).max(0))
                        .unwrap_or(0);
                    self.repo
                        .end_session(session_id, now_ms, duration_secs)
                        .await
                        .map_err(|e| e.to_string())?;
                    if config.notify_enabled {
                        self.notify_ended(streamer_id, duration_secs, now_ms).await;
                    }
                }
                states.insert(
                    streamer_id.to_owned(),
                    Phase {
                        kind: PhaseKind::WaitingOnline,
                        generation: phase.generation.wrapping_add(1),
                        next_check_ms: now_ms + online_delay_ms(config, now_ms),
                        session_id: None,
                        online_at_ms: None,
                        confirm_remaining: 0,
                    },
                );
            }
        }
        Ok(())
    }

    async fn notify_started(&self, streamer_id: &str, now_ms: i64) {
        let Ok(streamer) = self.streamer_repository.get_streamer(streamer_id).await else {
            return;
        };
        let _ = self
            .notification
            .notify(NotificationEvent::LiveLogStarted {
                streamer_id: streamer_id.to_owned(),
                streamer_name: streamer.name,
                timestamp: ms_to_ts(now_ms),
            })
            .await;
    }

    async fn notify_ended(&self, streamer_id: &str, duration_secs: i64, now_ms: i64) {
        let Ok(streamer) = self.streamer_repository.get_streamer(streamer_id).await else {
            return;
        };
        let _ = self
            .notification
            .notify(NotificationEvent::LiveLogEnded {
                streamer_id: streamer_id.to_owned(),
                streamer_name: streamer.name,
                duration_secs,
                timestamp: ms_to_ts(now_ms),
            })
            .await;
    }
}

fn ms_to_ts(ms: i64) -> Timestamp {
    Timestamp::from_millisecond(ms).unwrap_or_else(|_| Timestamp::now())
}

fn online_delay_ms(config: &LiveLogConfigDbModel, now_ms: i64) -> i64 {
    let (now_secs, schedule) = local_schedule_context(now_ms, config.online_poll_windows.as_deref());
    let interval_secs = schedule
        .as_ref()
        .and_then(|s| s.resolve_interval_secs(now_secs))
        .unwrap_or(config.online_fallback_interval_secs as u32)
        .max(MIN_POLL_INTERVAL_SECS);
    let mut delay_ms = i64::from(interval_secs) * 1000;
    if let Some(boundary_secs) = schedule.as_ref().and_then(|s| s.next_boundary_secs(now_secs)) {
        delay_ms = delay_ms.min(i64::from(boundary_secs) * 1000);
    }
    delay_ms.max(i64::from(MIN_POLL_INTERVAL_SECS) * 1000)
}

fn offline_delay_ms(config: &LiveLogConfigDbModel) -> i64 {
    (config.offline_poll_interval_secs as i64)
        .max(i64::from(MIN_POLL_INTERVAL_SECS))
        * 1000
}

fn local_schedule_context(now_ms: i64, windows: Option<&str>) -> (u32, Option<PollSchedule>) {
    let now = ms_to_ts(now_ms);
    let zoned = now.to_zoned_datetime(TimeZone::system());
    let offset_ms = i64::from(zoned.offset().seconds()) * 1000;
    let local_ms = now_ms + offset_ms;
    let now_secs = (local_ms.rem_euclid(86_400_000) / 1000) as u32;
    let schedule = windows
        .filter(|w| !w.trim().is_empty())
        .and_then(|w| match PollSchedule::from_compact_str(w) {
            Ok(schedule) => Some(schedule),
            Err(error) => {
                warn!(%error, windows = %w, "Live Hours: invalid online_poll_windows");
                None
            }
        });
    (now_secs, schedule)
}

/// Local-time start of the current week (Monday 00:00) and month (1st 00:00), in epoch ms.
pub fn local_period_starts(now: Timestamp) -> (i64, i64) {
    let zoned = now.to_zoned_datetime(TimeZone::system());
    let today = zoned.date();
    let mut week_day = today;
    while week_day.weekday() != Weekday::Monday {
        let Ok(previous) = week_day.yesterday() else {
            break;
        };
        week_day = previous;
    }
    let week_start = week_day
        .to_zoned_datetime(TimeZone::system())
        .map(|z| z.timestamp().as_millisecond())
        .unwrap_or_else(|_| now.as_millisecond());
    let month_start = Date::new(today.year(), today.month(), 1)
        .ok()
        .and_then(|first| first.to_zoned_datetime(TimeZone::system()).ok())
        .map(|z| z.timestamp().as_millisecond())
        .unwrap_or(week_start);
    (week_start, month_start)
}

/// Probe status through the shared credential/proxy/admission stack so Live Hours
/// never bypasses user-configured accounts, routes, rate limits, or remote backoff.
async fn probe_live(
    detector: Arc<StreamDetector>,
    streamer: StreamerMetadata,
    config_service: Arc<ConfigService<SqlxConfigRepository, SqlxStreamerRepository>>,
    admission: Arc<PlatformAdmission>,
    execution: Arc<CredentialExecutionService>,
) -> bool {
    let deadline = OperationDeadline::new(PROBE_DEADLINE);
    let Ok(config) = config_service.get_config_for_streamer(&streamer.id).await else {
        warn!(streamer_id = %streamer.id, "Live Hours: merged config unavailable");
        return false;
    };
    let platform_id = streamer.platform_config_id.clone();
    let route = config.proxy_route.clone();
    let policy = match &config.credential_policy {
        Some(policy) => policy.clone(),
        None => {
            let Ok(policy) = ResolvedCredentialPolicy::new(
                platform_id.clone(),
                CredentialOwner::Platform {
                    platform_id: platform_id.clone(),
                },
                CredentialSelection::None,
            ) else {
                return false;
            };
            policy
        }
    };

    let check = |snapshot: CredentialSnapshot| {
        let detector = Arc::clone(&detector);
        let streamer = streamer.clone();
        let config = Arc::clone(&config);
        let admission = Arc::clone(&admission);
        let platform_id = platform_id.clone();
        let route = route.clone();
        async move {
            let extras = managed_authentication_extras(
                streamer.platform(),
                config.platform_extras.clone(),
                &snapshot.material,
            );
            let cookies =
                (!snapshot.material.cookies.is_empty()).then(|| snapshot.material.cookies.clone());
            let proxy = snapshot.route.target.clone();
            let result = detector
                .check_status_with_cookies(
                    &streamer,
                    CheckContext {
                        cookies,
                        selection_config: Some(&config.stream_selection),
                        platform_extras: extras,
                        platform_metadata: None,
                        proxy: &proxy,
                        extractor: config.extractor,
                    },
                )
                .await;
            if let Err(srec_recorder::RecorderError::Extractor(error)) = &result {
                admission.observe(&platform_id, &route, error);
            }
            result.map(|detected| Extracted {
                preserve_health: !detected.status.is_live(),
                value: detected.status,
                session_cookies: None,
            })
        }
    };

    match execution
        .execute(&policy, None, false, deadline, &route, check)
        .await
        .map(|executed| executed.value)
    {
        Ok(LiveStatus::Live { .. }) => true,
        Ok(_) => {
            debug!(streamer_id = %streamer.id, "Live Hours: not live");
            false
        }
        Err(error) => {
            warn!(streamer_id = %streamer.id, %error, "Live Hours: status probe failed");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(windows: Option<&str>, fallback: i64, offline: i64) -> LiveLogConfigDbModel {
        LiveLogConfigDbModel {
            streamer_id: "s1".to_owned(),
            enabled: true,
            online_poll_windows: windows.map(str::to_owned),
            online_fallback_interval_secs: fallback,
            offline_poll_interval_secs: offline,
            notify_enabled: true,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn test_online_delay_ms_respects_window_and_boundary() {
        let cfg = config(Some("00:00-09:00=900, 09:00-24:00=300"), 900, 600);
        let now_ms = local_ms_for(8, 50, 0);
        let delay = online_delay_ms(&cfg, now_ms);
        assert!(delay <= 10 * 60_000, "must clamp to 09:00 boundary: {delay}");
        assert!(delay >= 60_000);
    }

    #[test]
    fn test_online_delay_ms_clamps_to_minimum() {
        let cfg = config(None, 10, 10);
        assert_eq!(online_delay_ms(&cfg, 0), 60_000);
        assert_eq!(offline_delay_ms(&cfg), 60_000);
    }

    #[test]
    fn test_offline_delay_ms_uses_per_streamer_value() {
        let cfg = config(None, 900, 1200);
        assert_eq!(offline_delay_ms(&cfg), 1_200_000);
    }

    #[test]
    fn test_local_period_starts_monday_and_first_of_month() {
        let now = Timestamp::from_second(1_800_000_000).unwrap();
        let (week, month) = local_period_starts(now);
        let week_zoned = ms_to_ts(week).to_zoned_datetime(TimeZone::system());
        assert_eq!(week_zoned.date().weekday().to_monday_one_offset(), 1);
        assert_eq!(week_zoned.hour(), 0);
        assert_eq!(week_zoned.minute(), 0);
        let month_zoned = ms_to_ts(month).to_zoned_datetime(TimeZone::system());
        assert_eq!(month_zoned.date().day(), 1);
        assert_eq!(month_zoned.hour(), 0);
    }

    fn local_ms_for(hour: i8, minute: i8, second: i8) -> i64 {
        let now = Timestamp::now();
        let zoned = now.to_zoned_datetime(TimeZone::system());
        let date = zoned.date();
        let target = Date::new(date.year(), date.month(), date.day())
            .unwrap()
            .at(hour, minute, second, 0)
            .to_zoned_datetime(TimeZone::system())
            .unwrap();
        target.timestamp().as_millisecond()
    }
}
