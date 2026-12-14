//! Monitor support modules for live status detection, batch precheck,
//! rate limiting, and check history recording.

mod batch_precheck;
pub mod check_history_writer;
mod detector;
mod rate_limiter;
mod types;
mod unrecordable;

pub(crate) use batch_precheck::{BatchAnswer, BatchPrecheck, GroupKey, Poll};
pub use check_history_writer::{CheckHistoryBroadcaster, CheckHistoryWriter};
#[cfg(any(test, feature = "test-support"))]
pub use detector::TestExtraction;
pub(crate) use detector::{CheckContext, DetectionResult};
pub use detector::{FilterReason, LiveStatus, StreamDetector, StreamInfo};
pub use rate_limiter::{RateLimiter, RateLimiterConfig, RateLimiterManager};
pub use srec_core::domain::streamer::FatalErrorType;
pub(crate) use types::batch_detection_enabled;
pub use types::{InfraBlockReason, MonitorConfig};
pub use unrecordable::UnrecordableRooms;
