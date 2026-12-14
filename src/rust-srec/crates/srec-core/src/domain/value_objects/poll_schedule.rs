//! Time-of-day polling schedule (分时段轮询).
//!
//! Sentry 的差异化能力之一：同一主播可以在不同时段使用不同的开播检测间隔
//! （黄金档高频、深夜低频），以兼顾及时性与抖音风控。
//!
//! 语义对齐参考实现 Dy-Danmu `resolve_schedule_interval`：
//!
//! - 命中某个时段 → 使用该时段的间隔；
//! - 未命中任何时段 → 回退到基准间隔（`streamer_check_delay_ms`）；
//! - 结束边界**不含**（`08:00-20:00` 表示到 20:00 为止）；
//! - `start > end` 表示跨零点（如 `22:00-06:00`）。
//!
//! 与参考实现的两处有意差异：
//!
//! 1. **配置形态是类型化的 JSON**（同时兼容参考实现的紧凑字符串写法）；
//! 2. **重叠时段在配置期即被拒绝**。参考实现是"先命中者胜"，因此
//!    `08:00-20:00=300, 12:00-14:00=60` 在 12 点会取到 300 而非更具体的 60，
//!    这是很容易踩的坑；直接拒绝重叠比保留一个反直觉的隐式规则更安全。

use std::fmt;

use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize};

/// 分时段间隔的硬下限（秒）。
///
/// 低于该值会显著提高被抖音风控的概率（Dy-Danmu 已实测验证），
/// 因此在配置层直接拒绝。注意该下限约束的是**配置的时段间隔**，
/// 不约束"为对齐时段边界而提前唤醒"的一次性定时器。
pub const MIN_POLL_INTERVAL_SECS: u32 = 60;

/// 一天的秒数，同时作为 `24:00` 的表示（结束边界不含，因此等于一天结束）。
const SECS_PER_DAY: u32 = 86_400;

/// 单个分时段窗口。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PollWindow {
    /// 窗口起点（当日秒数，`00:00` = 0）。
    pub start_secs: u32,
    /// 窗口终点（当日秒数，`24:00` = 86400）。结束边界不含。
    pub end_secs: u32,
    /// 该时段内使用的检测间隔（秒），须 >= [`MIN_POLL_INTERVAL_SECS`]。
    pub interval_secs: u32,
}

impl PollWindow {
    /// Create a window from time-of-day seconds.
    pub fn new(start_secs: u32, end_secs: u32, interval_secs: u32) -> Self {
        Self {
            start_secs,
            end_secs,
            interval_secs,
        }
    }

    /// Create a window from `HH:MM` strings.
    pub fn from_hhmm(start: &str, end: &str, interval_secs: u32) -> Result<Self, String> {
        Ok(Self {
            start_secs: parse_time_of_day(start)?,
            end_secs: parse_time_of_day(end)?,
            interval_secs,
        })
    }

    /// `true` when `now_secs`（当日秒数）落在本窗口内。结束边界不含。
    pub fn contains(&self, now_secs: u32) -> bool {
        if self.start_secs < self.end_secs {
            now_secs >= self.start_secs && now_secs < self.end_secs
        } else {
            // 跨零点（validation 保证此处 start > end）
            now_secs >= self.start_secs || now_secs < self.end_secs
        }
    }

    /// `true` when the window covers the whole day (`00:00-24:00`).
    pub fn is_full_day(&self) -> bool {
        self.start_secs == 0 && self.end_secs == SECS_PER_DAY
    }

    /// 起点，`HH:MM` 形式。
    pub fn start_hhmm(&self) -> String {
        format_time_of_day(self.start_secs)
    }

    /// 终点，`HH:MM` 形式（全天终点的 `24:00` 亦按此格式输出）。
    pub fn end_hhmm(&self) -> String {
        format_time_of_day(self.end_secs)
    }

    /// 将窗口拆成不跨零点的同日区间片段，便于重叠检测。
    fn same_day_segments(&self) -> Vec<(u32, u32)> {
        if self.start_secs < self.end_secs {
            vec![(self.start_secs, self.end_secs)]
        } else {
            vec![(self.start_secs, SECS_PER_DAY), (0, self.end_secs)]
        }
    }

    fn validate(&self) -> Result<(), PollScheduleError> {
        if self.start_secs > SECS_PER_DAY || self.end_secs > SECS_PER_DAY {
            return Err(PollScheduleError::new(format!(
                "时段 `{}`-`{}` 超出一天范围",
                self.start_hhmm(),
                self.end_hhmm()
            )));
        }
        if self.start_secs == self.end_secs {
            return Err(PollScheduleError::new(format!(
                "时段 `{}`-`{}` 为空；若要覆盖全天请写成 `00:00-24:00`",
                self.start_hhmm(),
                self.end_hhmm()
            )));
        }
        if self.interval_secs < MIN_POLL_INTERVAL_SECS {
            return Err(PollScheduleError::new(format!(
                "时段 `{}`-`{}` 的间隔 {} 秒低于下限 {} 秒（会被抖音风控拦截）",
                self.start_hhmm(),
                self.end_hhmm(),
                self.interval_secs,
                MIN_POLL_INTERVAL_SECS
            )));
        }
        Ok(())
    }
}

impl fmt::Display for PollWindow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}-{}={}s",
            self.start_hhmm(),
            self.end_hhmm(),
            self.interval_secs
        )
    }
}

/// 一组分时段窗口。
///
/// 空表示未配置分时段，调度退回基准间隔。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct PollSchedule {
    pub windows: Vec<PollWindow>,
}

impl PollSchedule {
    /// An empty schedule (no time-of-day overrides).
    pub fn new(windows: Vec<PollWindow>) -> Result<Self, PollScheduleError> {
        let schedule = Self { windows };
        schedule.validate()?;
        Ok(schedule)
    }

    /// `true` when no windows are configured.
    pub fn is_empty(&self) -> bool {
        self.windows.is_empty()
    }

    /// 当前命中的时段（`validate` 已拒绝重叠，因此最多命中一个）。
    pub fn active_window(&self, now_secs: u32) -> Option<&PollWindow> {
        self.windows.iter().find(|w| w.contains(now_secs))
    }

    /// 命中时段的间隔（秒）；未命中返回 `None`（调用方应回退到基准间隔）。
    pub fn resolve_interval_secs(&self, now_secs: u32) -> Option<u32> {
        self.active_window(now_secs)
            .map(|w| w.interval_secs.max(MIN_POLL_INTERVAL_SECS))
    }

    /// 距离下一个时段边界（任一窗口的起点或终点）还有多少秒。
    ///
    /// 用于让 actor 的定时器不要"跨过"边界：否则新时段的间隔最长要等一个
    /// 旧间隔才生效（例如深夜 600 秒的间隔会吃掉 08:00 切点后的 8 分钟）。
    pub fn next_boundary_secs(&self, now_secs: u32) -> Option<u32> {
        let now_secs = now_secs.min(SECS_PER_DAY - 1);
        self.windows
            .iter()
            .flat_map(|w| [w.start_secs, w.end_secs])
            // 边界与"现在"重合时按"一整天之后"计（该切点刚刚发生）。
            .map(|target| {
                if target > now_secs {
                    target - now_secs
                } else {
                    SECS_PER_DAY - now_secs + target
                }
            })
            .min()
    }

    /// Validate every window and reject overlapping ranges.
    pub fn validate(&self) -> Result<(), PollScheduleError> {
        for window in &self.windows {
            window.validate()?;
        }

        let segments: Vec<((u32, u32), &PollWindow)> = self
            .windows
            .iter()
            .flat_map(|w| w.same_day_segments().into_iter().map(move |s| (s, w)))
            .collect();

        for (i, (a, wa)) in segments.iter().enumerate() {
            for (b, wb) in segments.iter().skip(i + 1) {
                if a.0 < b.1 && b.0 < a.1 {
                    return Err(PollScheduleError::new(format!(
                        "时段重叠：`{}` 与 `{}` 有交集，请拆成互不重叠的时段",
                        wa, wb
                    )));
                }
            }
        }

        Ok(())
    }

    /// 从配置 JSON（如 `streamer_specific_config`）的 `poll_windows` 字段解析。
    ///
    /// 字段缺失或为 `null` → 空计划（`Ok`，表示"不分时段"）；
    /// 字段存在但非法 → `Err`，调用方应告警并退回"不分时段"，
    /// **不要**静默启用一个可能触发风控的间隔。
    ///
    /// 这是唯一的"配置 → 计划"解析入口：配置合并链路（`MergedConfig`）、
    /// 主播元数据的同步派生、API 写入校验都走这里，避免三处各写一遍。
    pub fn from_config_json(config: Option<&serde_json::Value>) -> Result<Self, String> {
        let Some(value) = config.and_then(|c| c.get("poll_windows")) else {
            return Ok(Self::default());
        };
        if value.is_null() {
            return Ok(Self::default());
        }

        serde_json::from_value::<Self>(value.clone()).map_err(|e| e.to_string())
    }

    /// Parse a stored configuration string: compact form, JSON array/object,
    /// or a JSON string. Empty input means "no schedule".
    pub fn from_stored_str(input: &str) -> Result<Self, String> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Ok(Self::default());
        }
        if trimmed.starts_with('[') || trimmed.starts_with('{') || trimmed.starts_with('"') {
            return serde_json::from_str(trimmed).map_err(|error| error.to_string());
        }
        Self::from_compact_str(trimmed).map_err(|error| error.to_string())
    }

    /// Parse reference implementation's compact form: `"08:00-20:00=300, 22:00-06:00=120"`.
    ///
    /// An empty string is an empty schedule; a malformed fragment is rejected
    /// instead of silently skipped.
    pub fn from_compact_str(input: &str) -> Result<Self, PollScheduleError> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Ok(Self::default());
        }

        let mut windows = Vec::new();
        for slot in trimmed.split(',') {
            let slot = slot.trim();
            if slot.is_empty() {
                continue;
            }
            let (range, interval) = slot.split_once('=').ok_or_else(|| {
                PollScheduleError::new(format!("片段 `{slot}` 缺少 `=间隔` 部分"))
            })?;
            let (start, end) = range.split_once('-').ok_or_else(|| {
                PollScheduleError::new(format!("片段 `{slot}` 缺少 `开始-结束` 部分"))
            })?;
            let interval_secs: u32 = interval.trim().parse().map_err(|_| {
                PollScheduleError::new(format!("片段 `{slot}` 的间隔不是合法整数秒"))
            })?;
            windows.push(
                PollWindow::from_hhmm(start.trim(), end.trim(), interval_secs).map_err(|e| {
                    PollScheduleError::new(format!("片段 `{slot}` 时间格式错误：{e}"))
                })?,
            );
        }

        Self::new(windows)
    }
}

impl fmt::Display for PollSchedule {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let parts: Vec<String> = self.windows.iter().map(|w| w.to_string()).collect();
        write!(f, "{}", parts.join(", "))
    }
}

/// 分时段配置错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollScheduleError(String);

impl PollScheduleError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

impl fmt::Display for PollScheduleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for PollScheduleError {}

/// 反序列化：接受窗口数组、含 `windows` 键的对象，或参考实现的紧凑字符串。
impl<'de> Deserialize<'de> for PollSchedule {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Compact(String),
            Windows(Vec<PollWindowRepr>),
            Object { windows: Vec<PollWindowRepr> },
        }

        let schedule = match Repr::deserialize(deserializer)? {
            Repr::Compact(s) => PollSchedule::from_compact_str(&s).map_err(de::Error::custom)?,
            Repr::Windows(windows) | Repr::Object { windows } => {
                let parsed = windows
                    .into_iter()
                    .map(PollWindowRepr::into_window)
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(de::Error::custom)?;
                PollSchedule::new(parsed).map_err(de::Error::custom)?
            }
        };

        Ok(schedule)
    }
}

/// `PollWindow` 的线上形态：时间为 `HH:MM` 字符串。
#[derive(Debug, Clone, Deserialize, Serialize)]
struct PollWindowRepr {
    start: String,
    end: String,
    interval_secs: u32,
}

impl PollWindowRepr {
    fn into_window(self) -> Result<PollWindow, String> {
        PollWindow::from_hhmm(&self.start, &self.end, self.interval_secs)
    }
}

impl From<PollWindow> for PollWindowRepr {
    fn from(window: PollWindow) -> Self {
        Self {
            start: window.start_hhmm(),
            end: window.end_hhmm(),
            interval_secs: window.interval_secs,
        }
    }
}

/// `PollWindow` 亦按 `HH:MM` 形式序列化，保持与配置输入一致。
impl Serialize for PollWindow {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        PollWindowRepr::from(*self).serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for PollWindow {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let repr = PollWindowRepr::deserialize(deserializer)?;
        let window = repr.into_window().map_err(de::Error::custom)?;
        window.validate().map_err(de::Error::custom)?;
        Ok(window)
    }
}

/// 解析 `HH:MM`（亦接受 `HH:MM:SS` 与表示一天结束的 `24:00`）为当日秒数。
fn parse_time_of_day(value: &str) -> Result<u32, String> {
    let raw = value.trim();
    if raw.is_empty() {
        return Err("时间为空".to_string());
    }

    let mut parts = raw.split(':');
    let hours: u32 = parts
        .next()
        .ok_or_else(|| "缺少小时".to_string())?
        .trim()
        .parse()
        .map_err(|_| format!("小时 `{raw}` 不是数字"))?;
    let minutes: u32 = match parts.next() {
        Some(v) => v
            .trim()
            .parse()
            .map_err(|_| format!("分钟 `{raw}` 不是数字"))?,
        None => 0,
    };
    let seconds: u32 = match parts.next() {
        Some(v) => v
            .trim()
            .parse()
            .map_err(|_| format!("秒 `{raw}` 不是数字"))?,
        None => 0,
    };
    if parts.next().is_some() {
        return Err(format!("时间 `{raw}` 格式应为 HH:MM"));
    }
    if minutes > 59 || seconds > 59 {
        return Err(format!("时间 `{raw}` 的分或秒超出 0-59"));
    }

    // `24:00` 是一天的结束边界，用 86400 表示。
    if hours == 24 {
        if minutes == 0 && seconds == 0 {
            return Ok(SECS_PER_DAY);
        }
        return Err(format!("时间 `{raw}` 非法：24 点只允许写成 24:00"));
    }
    if hours > 23 {
        return Err(format!("时间 `{raw}` 的小时超出 0-24"));
    }

    Ok(hours * 3600 + minutes * 60 + seconds)
}

/// 将当日秒数格式化为 `HH:MM`（86400 输出为 `24:00`）。
fn format_time_of_day(secs: u32) -> String {
    let hours = secs / 3600;
    let minutes = (secs % 3600) / 60;
    format!("{hours:02}:{minutes:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(json: &str) -> Result<PollSchedule, serde_json::Error> {
        serde_json::from_str(json)
    }

    #[test]
    fn parses_window_array() {
        let s = schedule(
            r#"[{"start":"08:00","end":"20:00","interval_secs":300},
                {"start":"22:00","end":"06:00","interval_secs":120}]"#,
        )
        .expect("valid windows");

        assert_eq!(s.windows.len(), 2);
        assert_eq!(s.windows[0].start_secs, 8 * 3600);
        assert_eq!(s.windows[0].end_secs, 20 * 3600);
        // 跨零点：起点晚于终点
        assert!(s.windows[1].start_secs > s.windows[1].end_secs);
    }

    #[test]
    fn parses_compact_reference_form() {
        // 参考实现 Dy-Danmu 的写法应当可直接使用
        let s = PollSchedule::from_compact_str("08:00-20:00=300, 22:00-24:00=90")
            .expect("compact form");

        assert_eq!(s.windows.len(), 2);
        assert_eq!(s.windows[1].end_secs, SECS_PER_DAY);
        assert_eq!(s.to_string(), "08:00-20:00=300s, 22:00-24:00=90s");
    }

    #[test]
    fn parses_compact_form_from_json_string() {
        let s = schedule(r#""08:00-20:00=300""#).expect("json string form");
        assert_eq!(s.windows.len(), 1);
    }

    #[test]
    fn empty_schedule_resolves_to_none() {
        let s = PollSchedule::default();
        assert!(s.is_empty());
        assert_eq!(s.resolve_interval_secs(12 * 3600), None);
        assert_eq!(s.next_boundary_secs(12 * 3600), None);
    }

    #[test]
    fn resolves_same_day_window_with_exclusive_end() {
        let s = PollSchedule::from_compact_str("08:00-20:00=300").unwrap();

        assert_eq!(s.resolve_interval_secs(7 * 3600 + 3599), None);
        // 起点含
        assert_eq!(s.resolve_interval_secs(8 * 3600), Some(300));
        assert_eq!(s.resolve_interval_secs(12 * 3600), Some(300));
        // 终点不含
        assert_eq!(s.resolve_interval_secs(20 * 3600), None);
    }

    #[test]
    fn resolves_overnight_window() {
        let s = PollSchedule::from_compact_str("22:00-06:00=120").unwrap();

        assert_eq!(s.resolve_interval_secs(23 * 3600), Some(120));
        assert_eq!(s.resolve_interval_secs(2 * 3600), Some(120));
        assert_eq!(s.resolve_interval_secs(21 * 3600 + 3599), None);
        assert_eq!(s.resolve_interval_secs(6 * 3600), None);
    }

    #[test]
    fn resolves_full_day_window() {
        let s = PollSchedule::from_compact_str("00:00-24:00=600").unwrap();

        assert!(s.windows[0].is_full_day());
        for hour in [0, 6, 12, 23] {
            assert_eq!(s.resolve_interval_secs(hour * 3600), Some(600));
        }
    }

    #[test]
    fn boundary_uses_nearest_edge() {
        let s = PollSchedule::from_compact_str("08:00-20:00=300").unwrap();

        // 07:00 → 距 08:00 起点 1 小时
        assert_eq!(s.next_boundary_secs(7 * 3600), Some(3600));
        // 19:00 → 距 20:00 终点 1 小时
        assert_eq!(s.next_boundary_secs(19 * 3600), Some(3600));
        // 21:00 → 距次日 08:00 起点 11 小时
        assert_eq!(s.next_boundary_secs(21 * 3600), Some(11 * 3600));
    }

    #[test]
    fn rejects_interval_below_hard_floor() {
        let err = schedule(r#"[{"start":"08:00","end":"20:00","interval_secs":30}]"#)
            .expect_err("30s 必须被拒绝");
        assert!(
            err.to_string().contains("低于下限 60 秒"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn rejects_empty_window() {
        let err = schedule(r#"[{"start":"08:00","end":"08:00","interval_secs":300}]"#)
            .expect_err("空时段必须被拒绝");
        assert!(err.to_string().contains("为空"), "unexpected error: {err}");
    }

    #[test]
    fn rejects_overlapping_windows_including_overnight() {
        // 同日重叠
        let err = schedule(
            r#"[{"start":"08:00","end":"20:00","interval_secs":300},
                {"start":"12:00","end":"14:00","interval_secs":120}]"#,
        )
        .expect_err("重叠必须被拒绝");
        assert!(err.to_string().contains("重叠"), "unexpected error: {err}");

        // 跨零点窗口的次日片段与同日窗口重叠
        let err = schedule(
            r#"[{"start":"22:00","end":"06:00","interval_secs":300},
                {"start":"05:00","end":"07:00","interval_secs":120}]"#,
        )
        .expect_err("跨零点重叠必须被拒绝");
        assert!(err.to_string().contains("重叠"), "unexpected error: {err}");
    }

    #[test]
    fn accepts_adjacent_windows_sharing_a_boundary() {
        let s = schedule(
            r#"[{"start":"08:00","end":"20:00","interval_secs":300},
                {"start":"20:00","end":"24:00","interval_secs":120}]"#,
        )
        .expect("首尾相接不算重叠");
        assert_eq!(s.windows.len(), 2);
    }

    #[test]
    fn compact_form_rejects_malformed_slot() {
        assert!(PollSchedule::from_compact_str("08:00-20:00").is_err());
        assert!(PollSchedule::from_compact_str("08:00-20:00=abc").is_err());
        assert!(PollSchedule::from_compact_str("25:00-26:00=300").is_err());
        // 空串是合法的"未配置"
        assert!(PollSchedule::from_compact_str("   ").unwrap().is_empty());
    }

    #[test]
    fn parse_and_format_roundtrip_midnight() {
        assert_eq!(parse_time_of_day("24:00").unwrap(), SECS_PER_DAY);
        assert_eq!(format_time_of_day(SECS_PER_DAY), "24:00");
        assert_eq!(parse_time_of_day("00:00").unwrap(), 0);
        assert_eq!(format_time_of_day(0), "00:00");
        assert_eq!(parse_time_of_day("09:05").unwrap(), 9 * 3600 + 5 * 60);
        assert_eq!(format_time_of_day(9 * 3600 + 5 * 60), "09:05");
    }
}
