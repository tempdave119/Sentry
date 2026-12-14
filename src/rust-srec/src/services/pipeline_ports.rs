//! Adapters bridging `ConfigService` and database repositories to the
//! pipeline module's narrow ports.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use tracing::{debug, warn};

use crate::config::ConfigService;
use crate::database::models::{
    LiveSessionDbModel, MediaFileType, MediaOutputDbModel, Pagination, TitleEntry,
};
use crate::database::repositories::{
    ConfigRepository, DirectDownloadRepository, SessionRepository, StreamerRepository,
};
use crate::pipeline::{
    PipelineError, PipelineManager, PipelineNotification, PipelineResult, PipelineSessionMeta,
    PipelineSessionPort, PipelineSessionSegment, PipelineSessionSummary, PipelineStreamerMeta,
    SessionPipelineConfig, SessionPipelineConfigPort,
};
use crate::recorder::{PipelineDrainStatus, RecorderPipelinePort};
use srec_core::CoreError;
use srec_core::domain::direct_download::{
    direct_download_correlation_id, strip_direct_download_correlation_id,
};
use srec_core::domain::session::SessionPipelineNotes;
use srec_recorder::{RecorderError, RecorderResult};

fn to_pipeline_error(error: RecorderError) -> PipelineError {
    match error {
        RecorderError::Core(error) => PipelineError::Core(error),
        RecorderError::Db(error) => PipelineError::from(error),
        other => PipelineError::other(other.to_string()),
    }
}

fn pipeline_to_recorder_error(error: PipelineError) -> RecorderError {
    match error {
        PipelineError::Core(error) => RecorderError::Core(error),
        PipelineError::Db(error) => RecorderError::from(error),
        other => RecorderError::other(other.to_string()),
    }
}

/// Adapter implementing [`SessionPipelineConfigPort`] via [`ConfigService`].
pub(crate) struct ConfigServicePipelineConfigPort<CR, SR>
where
    CR: ConfigRepository + Send + Sync + 'static,
    SR: StreamerRepository + Send + Sync + 'static,
{
    config_service: Arc<ConfigService<CR, SR>>,
}

impl<CR, SR> ConfigServicePipelineConfigPort<CR, SR>
where
    CR: ConfigRepository + Send + Sync + 'static,
    SR: StreamerRepository + Send + Sync + 'static,
{
    pub(crate) fn new(config_service: Arc<ConfigService<CR, SR>>) -> Self {
        Self { config_service }
    }
}

#[async_trait]
impl<CR, SR> SessionPipelineConfigPort for ConfigServicePipelineConfigPort<CR, SR>
where
    CR: ConfigRepository + Send + Sync + 'static,
    SR: StreamerRepository + Send + Sync + 'static,
{
    async fn get_session_pipeline_config(
        &self,
        streamer_id: &str,
    ) -> PipelineResult<SessionPipelineConfig> {
        let merged = self
            .config_service
            .get_config_for_streamer(streamer_id)
            .await
            .map_err(to_pipeline_error)?;
        Ok(SessionPipelineConfig {
            segment_pipeline: merged.pipeline.clone(),
            paired_segment_pipeline: merged.paired_segment_pipeline.clone(),
            session_complete_pipeline: merged.session_complete_pipeline.clone(),
            record_danmu: merged.record_danmu,
            auto_thumbnail: merged.auto_thumbnail,
        })
    }

    async fn get_platform_name(&self, platform_config_id: &str) -> PipelineResult<Option<String>> {
        match self
            .config_service
            .get_platform_config(platform_config_id)
            .await
        {
            Ok(platform) => Ok(Some(platform.platform_name)),
            Err(RecorderError::Core(CoreError::NotFound { .. })) => Ok(None),
            Err(error) => Err(to_pipeline_error(error)),
        }
    }
}

fn media_file_type_for_path(path: &str) -> Option<MediaFileType> {
    let ext = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())?
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "flv" | "mkv" | "webm" | "ts" | "mov" | "m4v" | "avi" | "mpg" | "mpeg" | "3gp"
        | "m2ts" => Some(MediaFileType::Video),
        "mp3" | "aac" | "m4a" | "wav" | "flac" | "ogg" | "opus" => Some(MediaFileType::Audio),
        "xml" => Some(MediaFileType::DanmuXml),
        "jpg" | "jpeg" | "png" | "webp" | "gif" => Some(MediaFileType::Thumbnail),
        _ => None,
    }
}

/// Adapter implementing [`PipelineSessionPort`] over database repositories.
pub(crate) struct DatabasePipelineSessionPort {
    session_repo: Arc<dyn SessionRepository>,
    streamer_repo: Option<Arc<dyn StreamerRepository>>,
    direct_download_repo: Option<Arc<dyn DirectDownloadRepository>>,
    config_port: Option<Arc<dyn SessionPipelineConfigPort>>,
}

impl DatabasePipelineSessionPort {
    pub(crate) fn new(session_repo: Arc<dyn SessionRepository>) -> Self {
        Self {
            session_repo,
            streamer_repo: None,
            direct_download_repo: None,
            config_port: None,
        }
    }

    pub(crate) fn with_streamer_repository(
        mut self,
        streamer_repo: Arc<dyn StreamerRepository>,
    ) -> Self {
        self.streamer_repo = Some(streamer_repo);
        self
    }

    pub(crate) fn with_direct_download_repository(
        mut self,
        direct_download_repo: Arc<dyn DirectDownloadRepository>,
    ) -> Self {
        self.direct_download_repo = Some(direct_download_repo);
        self
    }

    pub(crate) fn with_config_port(
        mut self,
        config_port: Arc<dyn SessionPipelineConfigPort>,
    ) -> Self {
        self.config_port = Some(config_port);
        self
    }
}

fn to_session_summary(session: LiveSessionDbModel) -> PipelineSessionSummary {
    PipelineSessionSummary {
        id: session.id,
        streamer_id: session.streamer_id,
        ended: session.end_time.is_some(),
    }
}

#[async_trait]
impl PipelineSessionPort for DatabasePipelineSessionPort {
    async fn session_has_thumbnail(&self, session_id: &str) -> PipelineResult<bool> {
        if strip_direct_download_correlation_id(session_id).is_some() {
            return Ok(false);
        }
        Ok(self
            .session_repo
            .first_thumbnail_id(session_id)
            .await?
            .is_some())
    }

    async fn record_thumbnail_output(
        &self,
        session_id: &str,
        output_path: &str,
        size_bytes: i64,
    ) -> PipelineResult<bool> {
        // Direct downloads do not have a `live_sessions` row, so skip the
        // `media_outputs` FK insert while keeping the generated thumbnail file on disk.
        if strip_direct_download_correlation_id(session_id).is_some() {
            debug!(
                session_id,
                output_path, "Skipping media_outputs thumbnail record for direct download"
            );
            return Ok(false);
        }
        // Best-effort dedupe: repeated retries/completions should not create duplicate rows.
        // (Schema does not enforce uniqueness on file_path.)
        if let Ok(existing) = self
            .session_repo
            .get_media_outputs_for_session(session_id)
            .await
        {
            let output_key = if cfg!(windows) {
                output_path.to_ascii_lowercase()
            } else {
                output_path.to_string()
            };

            if existing.iter().any(|row| {
                row.file_type == MediaFileType::Thumbnail.as_str() && {
                    let row_key = if cfg!(windows) {
                        row.file_path.to_ascii_lowercase()
                    } else {
                        row.file_path.clone()
                    };
                    row_key == output_key
                }
            }) {
                return Ok(false);
            }
        }

        let output = MediaOutputDbModel::new(
            session_id,
            output_path,
            MediaFileType::Thumbnail,
            size_bytes,
        );
        self.session_repo.create_media_output(&output).await?;
        Ok(true)
    }

    async fn sync_session_outputs(
        &self,
        session_id: &str,
        outputs: &[String],
    ) -> PipelineResult<()> {
        if strip_direct_download_correlation_id(session_id).is_some() {
            return Ok(());
        }
        let existing = self
            .session_repo
            .get_media_outputs_for_session(session_id)
            .await?;
        let output_key = |path: &str| {
            if cfg!(windows) {
                path.to_ascii_lowercase()
            } else {
                path.to_string()
            }
        };
        let mut known: std::collections::HashSet<String> = existing
            .iter()
            .map(|row| output_key(&row.file_path))
            .collect();
        for output_path in outputs {
            let key = output_key(output_path);
            if known.contains(&key) {
                continue;
            }
            let metadata = match tokio::fs::metadata(output_path).await {
                Ok(metadata) if metadata.is_file() => metadata,
                Ok(_) => continue,
                Err(error) => {
                    debug!(
                        session_id,
                        output_path,
                        %error,
                        "Skipping pipeline output that is not a readable local file"
                    );
                    continue;
                }
            };
            let Some(file_type) = media_file_type_for_path(output_path) else {
                debug!(
                    session_id,
                    output_path, "Skipping pipeline output with an untracked file type"
                );
                continue;
            };
            let size_bytes = i64::try_from(metadata.len()).unwrap_or(i64::MAX);
            let output = MediaOutputDbModel::new(session_id, output_path, file_type, size_bytes);
            match self.session_repo.create_media_output(&output).await {
                Ok(()) => {
                    known.insert(key);
                }
                Err(error) => {
                    warn!(
                        session_id,
                        output_path,
                        %error,
                        "Failed to register pipeline output for session"
                    );
                }
            }
        }
        for row in &existing {
            if Path::new(&row.file_path).exists() {
                continue;
            }
            if let Err(error) = self.session_repo.delete_media_output(&row.id).await {
                warn!(
                    session_id,
                    output_id = %row.id,
                    %error,
                    "Failed to drop stale session media output"
                );
            }
        }
        Ok(())
    }

    async fn mark_session_complete_dispatched(&self, session_id: &str) -> PipelineResult<()> {
        Ok(self
            .session_repo
            .mark_session_complete_dispatched(session_id)
            .await?)
    }

    async fn record_session_pipeline_notes(
        &self,
        session_id: &str,
        notes: &SessionPipelineNotes,
    ) -> PipelineResult<()> {
        let notes = serde_json::to_string(notes).map_err(CoreError::from)?;
        Ok(self
            .session_repo
            .set_session_pipeline_notes(session_id, &notes)
            .await?)
    }

    async fn session_pipeline_settled(&self, session_id: &str) -> PipelineResult<bool> {
        Ok(self
            .session_repo
            .session_pipeline_settled(session_id)
            .await?)
    }

    async fn list_session_ids_for_retirement(
        &self,
        streamer_id: &str,
    ) -> PipelineResult<Vec<String>> {
        let sessions = self
            .session_repo
            .list_sessions_for_retirement(streamer_id)
            .await?;
        Ok(sessions.into_iter().map(|session| session.id).collect())
    }

    async fn list_active_sessions(
        &self,
        limit: u32,
        offset: u32,
    ) -> PipelineResult<Vec<PipelineSessionSummary>> {
        let pagination = Pagination::new(limit, offset);
        let page = self.session_repo.list_active_sessions(&pagination).await?;
        Ok(page.into_iter().map(to_session_summary).collect())
    }

    async fn list_ended_sessions_pending_pipeline_recovery(
        &self,
        limit: u32,
        offset: u32,
    ) -> PipelineResult<Vec<PipelineSessionSummary>> {
        let pagination = Pagination::new(limit, offset);
        let page = self
            .session_repo
            .list_ended_sessions_pending_pipeline_recovery(&pagination)
            .await?;
        Ok(page.into_iter().map(to_session_summary).collect())
    }

    async fn get_session_summary(
        &self,
        session_id: &str,
    ) -> PipelineResult<Option<PipelineSessionSummary>> {
        match self.session_repo.get_session(session_id).await {
            Ok(session) => Ok(Some(to_session_summary(session))),
            Err(srec_sqlite::DbError::Core(CoreError::NotFound { .. })) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    async fn list_session_segments(
        &self,
        session_id: &str,
        limit: u32,
        offset: u32,
    ) -> PipelineResult<Vec<PipelineSessionSegment>> {
        let pagination = Pagination::new(limit, offset);
        let segments = self
            .session_repo
            .list_session_segments_page(session_id, &pagination)
            .await?;
        Ok(segments
            .into_iter()
            .map(|segment| PipelineSessionSegment {
                segment_index: segment.segment_index,
                file_path: segment.file_path,
            })
            .collect())
    }

    async fn list_session_danmu_outputs(&self, session_id: &str) -> PipelineResult<Vec<String>> {
        let outputs = self
            .session_repo
            .get_media_outputs_for_session(session_id)
            .await?;
        Ok(outputs
            .into_iter()
            .filter(|output| output.file_type == MediaFileType::DanmuXml.as_str())
            .map(|output| output.file_path)
            .collect())
    }

    async fn get_session_meta(
        &self,
        session_id: &str,
    ) -> PipelineResult<Option<PipelineSessionMeta>> {
        if let Some(download_id) = strip_direct_download_correlation_id(session_id) {
            let Some(repo) = self.direct_download_repo.as_ref() else {
                return Ok(None);
            };
            return match repo.get(download_id).await {
                Ok(download) => Ok(Some(PipelineSessionMeta {
                    title: Some(download.name),
                    started_at: crate::database::time::ms_to_datetime(
                        download.started_at.unwrap_or(download.created_at),
                    ),
                })),
                Err(srec_sqlite::DbError::Core(CoreError::NotFound { .. })) => Ok(None),
                Err(error) => Err(error.into()),
            };
        }

        match self.session_repo.get_session(session_id).await {
            Ok(session) => {
                let started_at = crate::database::time::ms_to_datetime(session.start_time);
                let title = session
                    .titles
                    .as_deref()
                    .and_then(|json| serde_json::from_str::<Vec<TitleEntry>>(json).ok())
                    .and_then(|entries| entries.into_iter().last().map(|entry| entry.title));
                Ok(Some(PipelineSessionMeta { title, started_at }))
            }
            Err(srec_sqlite::DbError::Core(CoreError::NotFound { .. })) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    async fn get_streamer_meta(
        &self,
        streamer_id: &str,
    ) -> PipelineResult<Option<PipelineStreamerMeta>> {
        if let Some(download_id) = strip_direct_download_correlation_id(streamer_id) {
            let Some(repo) = self.direct_download_repo.as_ref() else {
                return Ok(None);
            };
            return match repo.get(download_id).await {
                Ok(download) => Ok(Some(PipelineStreamerMeta {
                    name: download.name,
                    platform: Some("direct".to_owned()),
                })),
                Err(srec_sqlite::DbError::Core(CoreError::NotFound { .. })) => Ok(None),
                Err(error) => Err(error.into()),
            };
        }

        let Some(streamer_repo) = self.streamer_repo.as_ref() else {
            return Ok(None);
        };
        let streamer = match streamer_repo.get_streamer(streamer_id).await {
            Ok(streamer) => streamer,
            Err(srec_sqlite::DbError::Core(CoreError::NotFound { .. })) => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let platform = if let Some(config_port) = self.config_port.as_ref() {
            match config_port
                .get_platform_name(&streamer.platform_config_id)
                .await
            {
                Ok(platform) => platform,
                Err(error) => {
                    debug!(
                        streamer_id,
                        platform_id = %streamer.platform_config_id,
                        %error,
                        "Failed to look up platform name"
                    );
                    None
                }
            }
        } else {
            None
        };
        Ok(Some(PipelineStreamerMeta {
            name: streamer.name,
            platform,
        }))
    }
}

/// Adapter implementing [`srec_core::domain::direct_download::DirectDownloadPipelinePort`]
/// over [`PipelineManager`] and [`crate::database::repositories::PipelinePresetRepository`].
pub(crate) struct PipelineManagerDirectDownloadPort {
    pipeline_manager: Arc<PipelineManager>,
    preset_repository: Arc<dyn crate::database::repositories::PipelinePresetRepository>,
}

impl PipelineManagerDirectDownloadPort {
    pub(crate) fn new(
        pipeline_manager: Arc<PipelineManager>,
        preset_repository: Arc<dyn crate::database::repositories::PipelinePresetRepository>,
    ) -> Self {
        Self {
            pipeline_manager,
            preset_repository,
        }
    }
    async fn load_preset_dag(
        &self,
        preset_id: &str,
    ) -> srec_core::CoreResult<crate::database::models::DagPipelineDefinition> {
        let preset = match self
            .preset_repository
            .get_pipeline_preset(preset_id)
            .await
            .map_err(|e| CoreError::other(e.to_string()))?
        {
            Some(preset) => preset,
            None => self
                .preset_repository
                .get_pipeline_preset_by_name(preset_id)
                .await
                .map_err(|e| CoreError::other(e.to_string()))?
                .ok_or_else(|| CoreError::not_found("pipeline_preset", preset_id))?,
        };
        let raw_dag = preset.dag_definition.as_deref().ok_or_else(|| {
            CoreError::validation(format!(
                "Pipeline preset '{}' has no DAG definition",
                preset.name
            ))
        })?;
        let dag: crate::database::models::DagPipelineDefinition = serde_json::from_str(raw_dag)?;
        Ok(dag)
    }
}

#[async_trait]
impl srec_core::domain::direct_download::DirectDownloadPipelinePort
    for PipelineManagerDirectDownloadPort
{
    async fn validate_preset(&self, preset_id: &str) -> srec_core::CoreResult<()> {
        let dag = self.load_preset_dag(preset_id).await?;
        let analysis = self
            .pipeline_manager
            .analyze_dag_definition_without_tools(dag, None)
            .await
            .map_err(|e| CoreError::other(e.to_string()))?;
        if !analysis.errors.is_empty() {
            return Err(CoreError::validation(analysis.errors.join("; ")));
        }
        Ok(())
    }

    async fn enqueue_for_direct_download(
        &self,
        download_id: &str,
        _download_name: &str,
        preset_id: &str,
        output_paths: Vec<String>,
    ) -> srec_core::CoreResult<String> {
        let dag = self.load_preset_dag(preset_id).await?;
        let correlation = direct_download_correlation_id(download_id);
        let created = self
            .pipeline_manager
            .create_dag_pipeline(&correlation, &correlation, output_paths, dag)
            .await
            .map_err(|e| CoreError::PipelineError(e.to_string()))?;
        Ok(created.dag_id)
    }
}

/// Adapter implementing [`RecorderPipelinePort`] over [`PipelineManager`] so
/// the recorder layer stays decoupled from the pipeline crate.
pub(crate) struct PipelineManagerRecorderPort {
    pipeline_manager: Arc<PipelineManager>,
}

impl PipelineManagerRecorderPort {
    pub(crate) fn new(pipeline_manager: Arc<PipelineManager>) -> Self {
        Self { pipeline_manager }
    }
}

#[async_trait]
impl RecorderPipelinePort for PipelineManagerRecorderPort {
    async fn notify(&self, notification: PipelineNotification) -> RecorderResult<()> {
        self.pipeline_manager
            .handle_recorder_notification(notification)
            .await
            .map_err(pipeline_to_recorder_error)
    }

    async fn drain_for_streamer(
        &self,
        streamer_id: &str,
        timeout: Duration,
    ) -> RecorderResult<PipelineDrainStatus> {
        let drain = self
            .pipeline_manager
            .drain_for_streamer(streamer_id, timeout)
            .await
            .map_err(pipeline_to_recorder_error)?;
        Ok(PipelineDrainStatus {
            unsettled_sessions: drain.sessions.len(),
            outstanding_jobs: drain.jobs,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::{LiveSessionDbModel, StreamerDbModel};
    use crate::database::repositories::{SqlxSessionRepository, SqlxStreamerRepository};
    use crate::database::{init_pool_with_size, run_migrations};

    #[tokio::test]
    async fn sync_session_outputs_registers_pipeline_files_and_drops_stale_rows() {
        let pool = init_pool_with_size("sqlite::memory:", 1).await.unwrap();
        run_migrations(&pool).await.unwrap();
        let streamer_repo = SqlxStreamerRepository::new(pool.clone(), pool.clone());
        let mut streamer =
            StreamerDbModel::new("Sync", "https://example.com/sync", "platform-twitch");
        streamer.id = "sync-streamer".to_string();
        streamer_repo.create_streamer(&streamer).await.unwrap();

        let session_repo: Arc<dyn SessionRepository> =
            Arc::new(SqlxSessionRepository::new(pool.clone(), pool.clone()));
        let mut session = LiveSessionDbModel::new("sync-streamer");
        session.id = "sync-session".to_string();
        session.end_time = Some(crate::database::time::now_ms());
        session_repo.create_session(&session).await.unwrap();

        let dir = tempfile::tempdir().unwrap();
        let flv = dir.path().join("seg.flv");
        let mp4 = dir.path().join("seg.mp4");
        let xml = dir.path().join("seg.xml");
        tokio::fs::write(&flv, b"flv-bytes").await.unwrap();
        tokio::fs::write(&mp4, b"mp4-bytes!").await.unwrap();
        tokio::fs::write(&xml, b"<xml/>").await.unwrap();
        let flv_path = flv.to_string_lossy().to_string();
        let mp4_path = mp4.to_string_lossy().to_string();
        let xml_path = xml.to_string_lossy().to_string();
        let stale_path = dir.path().join("removed.flv").to_string_lossy().to_string();
        let missing_path = dir.path().join("missing.mp4").to_string_lossy().to_string();

        session_repo
            .create_media_output(&MediaOutputDbModel::new(
                "sync-session",
                &flv_path,
                MediaFileType::Video,
                9,
            ))
            .await
            .unwrap();
        session_repo
            .create_media_output(&MediaOutputDbModel::new(
                "sync-session",
                &stale_path,
                MediaFileType::Video,
                1,
            ))
            .await
            .unwrap();

        let port = DatabasePipelineSessionPort::new(session_repo.clone());
        port.sync_session_outputs(
            "sync-session",
            &[
                flv_path.clone(),
                mp4_path.clone(),
                xml_path.clone(),
                missing_path,
            ],
        )
        .await
        .unwrap();

        let mut rows = session_repo
            .get_media_outputs_for_session("sync-session")
            .await
            .unwrap();
        rows.sort_by(|left, right| left.file_path.cmp(&right.file_path));
        assert_eq!(rows.len(), 3);
        assert_eq!(
            rows.iter().filter(|row| row.file_path == flv_path).count(),
            1
        );
        let mp4_row = rows
            .iter()
            .find(|row| row.file_path == mp4_path)
            .expect("mp4 output row");
        assert_eq!(mp4_row.file_type, MediaFileType::Video.as_str());
        assert_eq!(mp4_row.size_bytes, 10);
        let xml_row = rows
            .iter()
            .find(|row| row.file_path == xml_path)
            .expect("xml output row");
        assert_eq!(xml_row.file_type, MediaFileType::DanmuXml.as_str());
        assert!(!rows.iter().any(|row| row.file_path == stale_path));

        port.sync_session_outputs("sync-session", &[mp4_path])
            .await
            .unwrap();
        let rows = session_repo
            .get_media_outputs_for_session("sync-session")
            .await
            .unwrap();
        assert_eq!(rows.len(), 3);
    }
}
