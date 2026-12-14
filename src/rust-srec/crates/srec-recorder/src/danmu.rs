//! Danmu (live comment) collection service module.
//!
//! This module provides functionality for collecting live comments (danmu/弹幕)
//! from streaming platforms during live sessions.
//!
//! Core types are re-exported from `sentry_platform_api::danmaku` for reusability.

pub use sentry_platform_api::ProviderRegistry;
pub use sentry_platform_api::danmaku::{
    AggregatorState, DanmuConnection, DanmuControlEvent, DanmuItem, DanmuMessage, DanmuProvider,
    DanmuStatistics, DanmuType, RateDataPoint, StatisticsAggregator, StatisticsConfig, TopTalker,
    WordFrequency, XmlDanmuWriter, escape_xml, message_type_to_int,
};

// Local modules (application-specific)
mod checkpoint;
pub mod events;
mod lifecycle;
pub mod room;
pub mod runner;
pub mod service;
mod statistics_session;
mod tap;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;

pub use events::DanmuEvent;
pub use lifecycle::CollectionSpec;
pub(crate) use lifecycle::CollectionStopReason;
pub use service::DanmuService;
pub use tap::DanmuTaps;
