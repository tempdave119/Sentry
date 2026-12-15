//! Douyin (抖音) danmu provider.
//!
//! Implements danmu collection for the Douyin streaming platform using the generic
//! WebSocket provider with Protobuf protocol for message encoding/decoding.

use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use flate2::read::GzDecoder;
use md5::{Digest, Md5};
use prost::Message as ProstMessage;
use rand::seq::IndexedRandom;
use reqwest::Client;
use tokio_tungstenite::tungstenite::http::{HeaderMap, HeaderValue, header};
use tokio_tungstenite::tungstenite::protocol::Message;
use tracing::{debug, warn};
use url::Url;

use crate::extractor::platforms::douyin::apis::{LIVE_DOUYIN_URL, WEBCAST_IM_FETCH_URL};
use crate::extractor::platforms::douyin::douyin_proto::webcast::im as proto;
use crate::extractor::platforms::douyin::generate_xbogus;
use crate::extractor::platforms::douyin::utils::{GlobalTtwidManager, browser_version};
use crate::danmaku::error::{DanmakuError, Result};
use crate::danmaku::websocket::{
    BoundedIdSet, DanmuProtocol, DanmuProtocolFactory, DanmuProtocolOutput,
    MAX_DECOMPRESSED_FRAME_BYTES, WebSocketDanmuProvider, read_bounded, ws_headers_origin_ua,
};
use crate::danmaku::{DanmuControlEvent, DanmuItem, DanmuMessage, DanmuType};
use crate::extractor::default::{DEFAULT_UA, default_client};
use crate::extractor::utils::{
    capture_group_1_owned, has_cookie, merge_cookie_headers,
};

use super::URL_REGEX;

/// Fallback Douyin WebSocket endpoints used when `/webcast/im/fetch/` does not
/// supply a usable `push_server`.
const DOUYIN_WS_FALLBACK_URLS: &[&str] = &[
    "wss://webcast100-ws-web-lq.douyin.com/webcast/im/push/v2/",
    "wss://webcast100-ws-web-hl.douyin.com/webcast/im/push/v2/",
    "wss://webcast100-ws-web-lf.douyin.com/webcast/im/push/v2/",
];

const DOUYIN_REFERER: &str = "https://live.douyin.com/";
const VERSION_CODE: &str = "180800";
const WEBCAST_SDK_VERSION: &str = "1.0.15";
const UPDATE_VERSION_CODE: &str = "1.0.15";

const PAYLOAD_TYPE_MSG: &str = "msg";
const PAYLOAD_TYPE_RECONNECT: &str = "reconnect";
const PAYLOAD_TYPE_ACK: &str = "ack";
const PAYLOAD_TYPE_CLOSE: &str = "close";

/// Heartbeat packet (`PushFrame { payload_type: "hb" }`).
const HEARTBEAT: &[u8] = b":\x02hb";
/// Default and minimum heartbeat interval in seconds.
const HEARTBEAT_INTERVAL_SECS: u64 = 10;
/// Upper clamp so a malformed server interval cannot disable heartbeats.
const MAX_HEARTBEAT_INTERVAL_SECS: u64 = 300;
/// Timeout for the best-effort `/webcast/im/fetch/` handshake request.
const IM_FETCH_TIMEOUT: Duration = Duration::from_secs(10);
/// Number of recent message IDs remembered to drop server re-deliveries.
const SEEN_MESSAGE_CAPACITY: usize = 2048;

#[derive(Debug, Default)]
struct ImHandshake {
    push_server: Option<Url>,
    cursor: Option<String>,
    internal_ext: Option<String>,
    heartbeat_interval: Option<Duration>,
}

/// Douyin Protocol Implementation.
#[derive(Clone)]
pub struct DouyinDanmuProtocol {
    client: Client,
    /// Optional cookies supplied by the factory or caller.
    cookies: Option<String>,
    /// Fresh `ttwid` fetched for the current attempt when `cookies` omits one.
    ttwid: Option<String>,
    /// Numeric room ID supplied through connection extras (`id_str`), if any.
    room_id: Option<String>,
    /// Heartbeat interval for the current connection attempt.
    heartbeat_interval: Duration,
    seen: BoundedIdSet<u64>,
    #[cfg(test)]
    im_fetch_url: Option<String>,
}

impl Default for DouyinDanmuProtocol {
    fn default() -> Self {
        Self::from_parts(default_client(), None)
    }
}

impl DouyinDanmuProtocol {
    fn from_parts(client: Client, cookies: Option<String>) -> Self {
        Self {
            client,
            cookies,
            ttwid: None,
            room_id: None,
            heartbeat_interval: Duration::from_secs(HEARTBEAT_INTERVAL_SECS),
            seen: BoundedIdSet::new(SEEN_MESSAGE_CAPACITY),
            #[cfg(test)]
            im_fetch_url: None,
        }
    }

    /// Create a new DouyinDanmuProtocol instance.
    pub fn new() -> Self {
        Self::default()
    }

    /// Create a new DouyinDanmuProtocol with cookies.
    pub fn with_cookies(cookies: impl Into<String>) -> Self {
        Self::from_parts(default_client(), Some(cookies.into()))
    }

    #[cfg(test)]
    fn with_im_fetch_url(mut self, url: impl Into<String>) -> Self {
        self.im_fetch_url = Some(url.into());
        self
    }

    fn numeric_room_id(room_id: &str) -> bool {
        !room_id.is_empty() && room_id.bytes().all(|b| b.is_ascii_digit())
    }

    fn host_in_domain(host: &str, domain: &str) -> bool {
        let h = host.as_bytes();
        let d = domain.as_bytes();
        h.eq_ignore_ascii_case(d)
            || (h.len() > d.len()
                && h[h.len() - d.len() - 1] == b'.'
                && h[h.len() - d.len()..].eq_ignore_ascii_case(d))
    }

    fn validate_push_server_url(raw: &str) -> Option<Url> {
        let parsed = Url::parse(raw.trim()).ok()?;
        if parsed.scheme() != "wss"
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.fragment().is_some()
        {
            return None;
        }
        let host = parsed.host_str()?;
        let allowed = ["douyin.com", "amemv.com", "snssdk.com"]
            .into_iter()
            .any(|domain| Self::host_in_domain(host, domain));
        allowed.then_some(parsed)
    }

    fn clamp_heartbeat_interval(raw: u64) -> Option<Duration> {
        // The wire field is signed int64 in Douyin's IM schema (e.g. -1 arrives as u64::MAX).
        let secs = raw as i64;
        (secs > 0).then(|| {
            Duration::from_secs(
                (secs as u64).clamp(HEARTBEAT_INTERVAL_SECS, MAX_HEARTBEAT_INTERVAL_SECS),
            )
        })
    }

    /// Decodes a `Response` payload, transparently decompressing gzip frames.
    ///
    /// Valid protobuf wire bytes never begin with `0x1f` (wire type 7 is invalid),
    /// so gzip magic reliably distinguishes compressed payloads even when framing
    /// headers are omitted or mislabeled.
    fn decode_im_response(data: &[u8]) -> Result<proto::Response> {
        if data.starts_with(&[0x1f, 0x8b]) {
            let decompressed = read_bounded(
                GzDecoder::new(data),
                MAX_DECOMPRESSED_FRAME_BYTES,
                "Douyin gzip",
            )?;
            Ok(proto::Response::decode(decompressed.as_slice())?)
        } else {
            Ok(proto::Response::decode(data)?)
        }
    }

    async fn try_fetch_im_handshake(
        &self,
        room_id: &str,
        user_id: &str,
        cookie_header: Option<&str>,
    ) -> Result<ImHandshake> {
        #[cfg(test)]
        let endpoint = self.im_fetch_url.as_deref().unwrap_or(WEBCAST_IM_FETCH_URL);
        #[cfg(not(test))]
        let endpoint = WEBCAST_IM_FETCH_URL;

        let mut request = self
            .client
            .get(endpoint)
            .timeout(IM_FETCH_TIMEOUT)
            .header(reqwest::header::USER_AGENT, DEFAULT_UA)
            .header(reqwest::header::REFERER, DOUYIN_REFERER)
            .header(
                reqwest::header::ACCEPT,
                "application/protobuffer, application/octet-stream, */*",
            )
            .query(&[
                ("aid", "6383"),
                ("app_name", "douyin_web"),
                ("live_id", "1"),
                ("device_platform", "web"),
                ("language", "zh-CN"),
                ("browser_language", "zh-CN"),
                ("browser_platform", "Win32"),
                ("browser_name", "Chrome"),
                ("browser_version", browser_version()),
                ("room_id", room_id),
                ("resp_content_type", "protobuf"),
                ("did_rule", "3"),
                ("fetch_rule", "1"),
                ("endpoint", "live_pc"),
                ("support_wrds", "1"),
                ("user_unique_id", user_id),
                ("im_path", "/webcast/im/fetch/"),
                ("cursor", ""),
                ("internal_ext", ""),
                ("last_rtt", "0"),
                ("version_code", VERSION_CODE),
            ]);

        if let Some(cookies) = cookie_header
            && !cookies.is_empty()
            && let Ok(mut value) = reqwest::header::HeaderValue::from_str(cookies)
        {
            value.set_sensitive(true);
            request = request.header(reqwest::header::COOKIE, value);
        }

        let response = request
            .send()
            .await
            .map_err(|e| DanmakuError::connection(format!("im/fetch request: {e}")))?;
        if !response.status().is_success() {
            return Err(DanmakuError::connection(format!(
                "im/fetch HTTP {}",
                response.status()
            )));
        }
        if response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| {
                ct.as_bytes()
                    .windows(4)
                    .any(|w| w.eq_ignore_ascii_case(b"json"))
            })
        {
            return Err(DanmakuError::protocol("im/fetch returned JSON"));
        }

        let body = response
            .bytes()
            .await
            .map_err(|e| DanmakuError::connection(format!("im/fetch body: {e}")))?;
        if body.is_empty()
            || body.len() > MAX_DECOMPRESSED_FRAME_BYTES
            || matches!(body[0], b'{' | b'<')
        {
            return Err(DanmakuError::protocol(format!(
                "im/fetch returned unusable payload ({} bytes)",
                body.len()
            )));
        }

        let im_response = Self::decode_im_response(&body)?;
        let push_server = Self::validate_push_server_url(&im_response.push_server)
            .or_else(|| Self::validate_push_server_url(&im_response.push_server_v2));

        Ok(ImHandshake {
            push_server,
            cursor: (!im_response.cursor.is_empty()).then_some(im_response.cursor),
            internal_ext: (!im_response.internal_ext.is_empty())
                .then_some(im_response.internal_ext),
            heartbeat_interval: Self::clamp_heartbeat_interval(im_response.heartbeat_duration),
        })
    }

    /// Best-effort Web `/webcast/im/fetch/` handshake returning room-assigned
    /// `push_server`, `cursor`, `internal_ext`, and heartbeat cadence.
    async fn fetch_im_handshake(
        &self,
        room_id: &str,
        user_id: &str,
        cookie_header: Option<&str>,
    ) -> Option<ImHandshake> {
        match self
            .try_fetch_im_handshake(room_id, user_id, cookie_header)
            .await
        {
            Ok(handshake) => Some(handshake),
            Err(error) => {
                debug!(%error, "Douyin im/fetch handshake failed; falling back to default hosts");
                None
            }
        }
    }

    /// Computes lowercase ASCII hex MD5 of the webcast WebSocket signature input
    /// directly on the stack without intermediate string allocation.
    fn signature_md5_hex(room_id: &str, user_id: &str) -> [u8; 32] {
        const HEX: &[u8; 16] = b"0123456789abcdef";

        let mut hasher = Md5::new();
        for part in [
            "live_id=1,aid=6383,version_code=",
            VERSION_CODE,
            ",webcast_sdk_version=",
            WEBCAST_SDK_VERSION,
            ",room_id=",
            room_id,
            ",sub_room_id=,sub_channel_id=,did_rule=3,user_unique_id=",
            user_id,
            ",device_platform=web,device_type=,ac=,identity=audience",
        ] {
            hasher.update(part.as_bytes());
        }
        let digest = hasher.finalize();
        let mut hex = [0u8; 32];
        for (i, &byte) in digest.iter().enumerate() {
            hex[i * 2] = HEX[(byte >> 4) as usize];
            hex[i * 2 + 1] = HEX[(byte & 0x0f) as usize];
        }
        hex
    }

    /// Creates the WebSocket URL with all required parameters properly percent-encoded.
    fn build_websocket_url(
        room_id: &str,
        user_id: &str,
        handshake: Option<ImHandshake>,
    ) -> Result<String> {
        let (push_server, cursor, internal_ext) = match handshake {
            Some(h) => (h.push_server, h.cursor, h.internal_ext),
            None => (None, None, None),
        };

        let mut url = match push_server {
            Some(url) => url,
            None => {
                let mut rng = rand::rng();
                let fallback = DOUYIN_WS_FALLBACK_URLS
                    .choose(&mut rng)
                    .copied()
                    .unwrap_or(DOUYIN_WS_FALLBACK_URLS[0]);
                Url::parse(fallback).map_err(|e| {
                    DanmakuError::connection(format!("invalid Douyin WebSocket URL: {e}"))
                })?
            }
        };

        let md5_hash = Self::signature_md5_hex(room_id, user_id);
        let signature_bytes = generate_xbogus(&md5_hash, 1);
        let signature = std::str::from_utf8(&signature_bytes)
            .map_err(|e| DanmakuError::protocol(format!("non-ASCII xbogus signature: {e}")))?;

        {
            let mut query = url.query_pairs_mut();
            for (key, value) in [
                ("app_name", "douyin_web"),
                ("aid", "6383"),
                ("live_id", "1"),
                ("device_platform", "web"),
                ("compress", "gzip"),
                ("browser_language", "zh-CN"),
                ("browser_platform", "Win32"),
                ("browser_name", "Mozilla"),
                ("browser_version", browser_version()),
                ("enter_from", "web_live"),
                ("version_code", VERSION_CODE),
                ("webcast_sdk_version", WEBCAST_SDK_VERSION),
                ("update_version_code", UPDATE_VERSION_CODE),
                ("host", LIVE_DOUYIN_URL),
                ("did_rule", "3"),
                ("identity", "audience"),
                ("endpoint", "live_pc"),
                ("need_persist_msg_count", "15"),
                ("heartbeatDuration", "0"),
                ("room_id", room_id),
                ("user_unique_id", user_id),
            ] {
                query.append_pair(key, value);
            }
            if let Some(cursor) = cursor.as_deref() {
                query.append_pair("cursor", cursor);
            }
            if let Some(internal_ext) = internal_ext.as_deref() {
                query.append_pair("internal_ext", internal_ext);
            }
            query.append_pair("signature", signature);
        }

        Ok(url.into())
    }

    /// Generate a random user unique ID.
    fn generate_user_unique_id() -> String {
        const BASE: u64 = 7_300_000_000_000_000_000;
        const RANGE: u64 = 699_999_999_999_999_999;
        // `SystemTime` can be before UNIX_EPOCH on misconfigured systems; default to 0.
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        (BASE + (ts % RANGE)).to_string()
    }

    fn create_ack_packet(log_id: u64, internal_ext: Vec<u8>) -> Bytes {
        let ack_frame = proto::PushFrame {
            log_id,
            payload_type: PAYLOAD_TYPE_ACK.to_string(),
            payload: internal_ext,
            ..Default::default()
        };
        Bytes::from(ack_frame.encode_to_vec())
    }

    fn header_value<'a>(frame: &'a proto::PushFrame, key: &str) -> Option<&'a str> {
        frame
            .headers
            .iter()
            .find(|h| h.key == key)
            .map(|h| h.value.as_str())
    }

    /// Decodes a `PushFrame` from raw bytes, decompressing gzip payloads when present
    /// and returning `None` for control/non-message frames (such as `close` or `hb`).
    fn decode_push_frame(data: &[u8]) -> Result<(proto::PushFrame, Option<proto::Response>)> {
        let frame = proto::PushFrame::decode(data)?;
        if !matches!(
            frame.payload_type.as_str(),
            PAYLOAD_TYPE_MSG | PAYLOAD_TYPE_RECONNECT | ""
        ) || frame.payload.is_empty()
        {
            return Ok((frame, None));
        }

        let response = Self::decode_im_response(&frame.payload)?;
        Ok((frame, Some(response)))
    }

    /// Common message ID and `create_time` from a protobuf `Common`.
    fn extract_common_info(common: Option<&proto::Common>) -> (String, u64) {
        match common {
            Some(common) => (common.msg_id.to_string(), common.create_time),
            None => (String::new(), 0),
        }
    }

    /// Event time (seconds) or `common.create_time` (milliseconds) as a timestamp;
    /// falls back to now when both are zero.
    fn message_timestamp(event_time_secs: u64, common_time_ms: u64) -> jiff::Timestamp {
        let millis = if event_time_secs != 0 {
            Some(event_time_secs.saturating_mul(1000))
        } else if common_time_ms != 0 {
            Some(common_time_ms)
        } else {
            None
        };
        millis
            .and_then(|t| i64::try_from(t).ok())
            .and_then(|t| jiff::Timestamp::from_millisecond(t).ok())
            .unwrap_or_else(jiff::Timestamp::now)
    }

    /// Gift display name and price; the message's own fields win, with
    /// `礼物#<id>` as the name fallback. Source labels are recorded in the
    /// metadata so mapping coverage can be measured later.
    fn resolve_gift(
        message_name: Option<&str>,
        gift_id: u64,
        message_diamond: u64,
    ) -> (String, u64, &'static str, &'static str) {
        let (name, name_source) = match message_name.map(str::trim) {
            Some(name) if !name.is_empty() => (name.to_string(), "message"),
            _ => (format!("礼物#{gift_id}"), "id-fallback"),
        };
        let (price, price_source) = if message_diamond > 0 {
            (message_diamond, "message")
        } else {
            (0, "unknown")
        };
        (name, price, name_source, price_source)
    }

    /// Gift text: `名称 x数量 (价格抖币)`; the price suffix is omitted when unknown.
    fn gift_content(name: &str, count: u64, price: u64) -> String {
        if price > 0 {
            format!("{name} x{count} ({price}抖币)")
        } else {
            format!("{name} x{count}")
        }
    }

    /// Parses a list of messages from a `Response` into danmu items.
    ///
    /// Each message type decodes in its own helper so this frame stays small:
    /// the generated protobuf structs are large, and keeping several in one
    /// frame overflows small stacks in debug builds.
    fn parse_response_messages(&mut self, messages_list: &[proto::Message]) -> Vec<DanmuItem> {
        let mut parsed = Vec::new();
        // 收到的消息类型分布：未识别或解码失败的消息静默丢弃时，靠它区分
        // "平台没下发"和"我们没解析"。仅 debug 级输出。
        let mut method_counts: HashMap<&str, u32> = HashMap::new();
        let mut unhandled_counts: HashMap<&str, u32> = HashMap::new();

        for message in messages_list {
            if message.msg_id != 0 && !self.seen.insert(message.msg_id) {
                continue;
            }
            let method = message.method.as_str();
            *method_counts.entry(method).or_insert(0) += 1;
            let payload = message.payload.as_ref();
            let item = match method {
                "WebcastChatMessage" => Self::parse_chat_message(payload),
                "WebcastControlMessage" => Self::parse_control_message(payload),
                "WebcastLikeMessage" => Self::parse_like_message(payload),
                "WebcastMemberMessage" => Self::parse_member_message(payload),
                "WebcastSocialMessage" => Self::parse_social_message(payload),
                "WebcastRoomUserSeqMessage" => Self::parse_room_user_seq_message(payload),
                "WebcastRoomStatsMessage" => Self::parse_room_stats_message(payload),
                "WebcastFansclubMessage" => Self::parse_fansclub_message(payload),
                "WebcastRoomMessage" => Self::parse_room_message(payload),
                "WebcastGiftMessage" => Self::parse_gift_message(payload),
                "WebcastLightGiftMessage" => Self::parse_light_gift_message(payload),
                other => {
                    *unhandled_counts.entry(other).or_insert(0) += 1;
                    None
                }
            };
            if let Some(item) = item {
                parsed.push(item);
            }
        }

        if tracing::enabled!(tracing::Level::DEBUG) {
            let unhandled_total: u32 = unhandled_counts.values().sum();
            debug!(
                total = messages_list.len(),
                parsed = parsed.len(),
                unhandled = unhandled_total,
                methods = ?method_counts,
                unhandled_methods = ?unhandled_counts,
                "douyin danmu batch"
            );
        }

        parsed
    }

    #[inline(never)]
    fn parse_chat_message(payload: &[u8]) -> Option<DanmuItem> {
        let chat_msg = proto::ChatMessage::decode(payload).ok()?;
        let (user_id, username) = match chat_msg.user {
            Some(user) => (user.id.to_string(), user.nickname),
            None => (String::new(), String::new()),
        };
        let (msg_id, create_time) = Self::extract_common_info(chat_msg.common.as_ref());

        // Extract color from rtf_content_v2 or rtf_content, fallback to white.
        let color = chat_msg
            .rtf_content_v2
            .and_then(|c| c.default_format)
            .map(|f| f.color)
            .filter(|c| !c.is_empty())
            .or_else(|| {
                chat_msg
                    .rtf_content
                    .and_then(|c| c.default_format)
                    .map(|f| f.color)
                    .filter(|c| !c.is_empty())
            })
            .unwrap_or_else(|| "#FFFFFF".to_string());

        // Timestamp: event_time > common.create_time > current time.
        let timestamp = Self::message_timestamp(chat_msg.event_time, create_time);
        let danmu = DanmuMessage::chat(msg_id, user_id, username, chat_msg.content)
            .with_timestamp(timestamp)
            .with_color(color);
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_control_message(payload: &[u8]) -> Option<DanmuItem> {
        let control_msg = proto::ControlMessage::decode(payload).ok()?;
        // Douyin: treat only action == 3 as a stream-closed signal.
        if control_msg.action != 3 {
            return None;
        }
        let tips = control_msg.tips.trim();
        let tips = (!tips.is_empty()).then(|| tips.to_owned());
        Some(DanmuItem::Control(DanmuControlEvent::StreamClosed {
            message: tips,
            action: Some(control_msg.action),
        }))
    }

    #[inline(never)]
    fn parse_like_message(payload: &[u8]) -> Option<DanmuItem> {
        let like = proto::LikeMessage::decode(payload).ok()?;
        let user = like.user.as_ref();
        let (msg_id, create_time) = Self::extract_common_info(like.common.as_ref());
        let danmu = DanmuMessage::typed(
            DanmuType::Like,
            msg_id,
            user.map(|u| u.id.to_string()).unwrap_or_default(),
            user.map(|u| u.nickname.clone()).unwrap_or_default(),
            format!("点赞 x{}", like.count.max(1)),
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("like_count", serde_json::json!(like.count))
        .with_metadata("like_total", serde_json::json!(like.total));
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_member_message(payload: &[u8]) -> Option<DanmuItem> {
        let member = proto::MemberMessage::decode(payload).ok()?;
        let user = member.user.as_ref();
        let (msg_id, create_time) = Self::extract_common_info(member.common.as_ref());
        let content = if member.action_description.trim().is_empty() {
            "进入直播间".to_string()
        } else {
            member.action_description.clone()
        };
        let danmu = DanmuMessage::typed(
            DanmuType::UserJoin,
            msg_id,
            user.map(|u| u.id.to_string()).unwrap_or_default(),
            user.map(|u| u.nickname.clone()).unwrap_or_default(),
            content,
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("member_count", serde_json::json!(member.member_count))
        .with_metadata("enter_type", serde_json::json!(member.enter_type));
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_social_message(payload: &[u8]) -> Option<DanmuItem> {
        let social = proto::SocialMessage::decode(payload).ok()?;
        let user = social.user.as_ref();
        let (msg_id, create_time) = Self::extract_common_info(social.common.as_ref());
        let danmu = DanmuMessage::typed(
            DanmuType::Follow,
            msg_id,
            user.map(|u| u.id.to_string()).unwrap_or_default(),
            user.map(|u| u.nickname.clone()).unwrap_or_default(),
            "关注了主播",
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("follow_count", serde_json::json!(social.follow_count));
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_room_user_seq_message(payload: &[u8]) -> Option<DanmuItem> {
        let seq = proto::RoomUserSeqMessage::decode(payload).ok()?;
        let (msg_id, create_time) = Self::extract_common_info(seq.common.as_ref());
        let content = if seq.total_user_str.trim().is_empty() {
            format!("在线 {} 人", seq.total_user)
        } else {
            format!("在线 {}", seq.total_user_str.trim())
        };
        let danmu = DanmuMessage::typed(
            DanmuType::Stats,
            msg_id,
            String::new(),
            String::new(),
            content,
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("total_user", serde_json::json!(seq.total_user))
        .with_metadata("popularity", serde_json::json!(seq.popularity))
        .with_metadata(
            "online_user_for_anchor",
            serde_json::json!(seq.online_user_for_anchor),
        )
        .with_metadata(
            "total_pv_for_anchor",
            serde_json::json!(seq.total_pv_for_anchor),
        );
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_room_stats_message(payload: &[u8]) -> Option<DanmuItem> {
        let stats = proto::RoomStatsMessage::decode(payload).ok()?;
        if stats.is_hidden {
            return None;
        }
        let (msg_id, create_time) = Self::extract_common_info(stats.common.as_ref());
        let content = [
            stats.display_long.as_str(),
            stats.display_middle.as_str(),
            stats.display_short.as_str(),
        ]
        .into_iter()
        .find(|s| !s.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string();
        let content = if content.is_empty() {
            format!("房间统计 {}", stats.display_value)
        } else {
            content
        };
        let danmu = DanmuMessage::typed(
            DanmuType::Stats,
            msg_id,
            String::new(),
            String::new(),
            content,
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("room_stats", serde_json::json!(true))
        .with_metadata("display_value", serde_json::json!(stats.display_value))
        .with_metadata("total", serde_json::json!(stats.total))
        .with_metadata("display_type", serde_json::json!(stats.display_type));
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_fansclub_message(payload: &[u8]) -> Option<DanmuItem> {
        let fansclub = proto::FansclubMessage::decode(payload).ok()?;
        let user = fansclub.user.as_ref();
        let (msg_id, create_time) = Self::extract_common_info(fansclub.common.as_ref());
        let content = if fansclub.content.trim().is_empty() {
            "粉丝团消息".to_string()
        } else {
            fansclub.content.clone()
        };
        let danmu = DanmuMessage::typed(
            DanmuType::FansClub,
            msg_id,
            user.map(|u| u.id.to_string()).unwrap_or_default(),
            user.map(|u| u.nickname.clone()).unwrap_or_default(),
            content,
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("action", serde_json::json!(fansclub.action))
        .with_metadata("left_diamond", serde_json::json!(fansclub.left_diamond));
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_room_message(payload: &[u8]) -> Option<DanmuItem> {
        let room = proto::RoomMessage::decode(payload).ok()?;
        let (msg_id, create_time) = Self::extract_common_info(room.common.as_ref());
        let content = if room.content.trim().is_empty() {
            "直播间公告".to_string()
        } else {
            room.content.clone()
        };
        let danmu = DanmuMessage::typed(
            DanmuType::RoomInfo,
            msg_id,
            String::new(),
            String::new(),
            content,
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata(
            "room_message_type",
            serde_json::json!(room.room_message_type),
        );
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_gift_message(payload: &[u8]) -> Option<DanmuItem> {
        let gift_msg = proto::GiftMessage::decode(payload).ok()?;
        let user = gift_msg.user.as_ref();
        let (msg_id, create_time) = Self::extract_common_info(gift_msg.common.as_ref());
        let gift = gift_msg.gift.as_ref();
        let gift_id = gift.map(|g| g.id).unwrap_or(gift_msg.gift_id);
        let (gift_name, diamond, name_source, price_source) = Self::resolve_gift(
            gift.map(|g| g.name.as_str()),
            gift_id,
            gift.map(|g| g.diamond_count.max(0) as u64).unwrap_or(0),
        );
        let count = if gift_msg.count > 0 {
            gift_msg.count
        } else {
            gift_msg.repeat_count.max(1)
        };
        let danmu = DanmuMessage::typed(
            DanmuType::Gift,
            msg_id,
            user.map(|u| u.id.to_string()).unwrap_or_default(),
            user.map(|u| u.nickname.clone()).unwrap_or_default(),
            Self::gift_content(&gift_name, count, diamond),
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("gift_id", serde_json::json!(gift_id))
        // Key names shared with the XML writer's gift_to_xml.
        .with_metadata("gift_name", serde_json::json!(gift_name))
        .with_metadata("gift_count", serde_json::json!(count))
        .with_metadata("price", serde_json::json!(diamond))
        .with_metadata("diamond_count", serde_json::json!(diamond))
        .with_metadata("name_source", serde_json::json!(name_source))
        .with_metadata("price_source", serde_json::json!(price_source));
        Some(DanmuItem::Message(danmu))
    }

    #[inline(never)]
    fn parse_light_gift_message(payload: &[u8]) -> Option<DanmuItem> {
        let light = proto::LightGiftMessage::decode(payload).ok()?;
        let (msg_id, create_time) = Self::extract_common_info(light.common.as_ref());
        let info = light.gift_info.as_ref();
        let struct_info = light.gift_struct.as_ref();
        let gift_id = info
            .map(|i| i.gift_id)
            .filter(|&id| id != 0)
            .or_else(|| struct_info.map(|g| g.id))
            .unwrap_or_default();
        let message_diamond = info
            .map(|i| i.diamond_count)
            .filter(|&count| count > 0)
            .or_else(|| struct_info.map(|g| g.diamond_count.max(0) as u64))
            .unwrap_or_default();
        let (gift_name, diamond, name_source, price_source) = Self::resolve_gift(
            struct_info.map(|g| g.name.as_str()),
            gift_id,
            message_diamond,
        );
        let count = if light.count > 0 {
            light.count
        } else {
            light.repeat_count.max(1)
        };
        let danmu = DanmuMessage::typed(
            DanmuType::Gift,
            msg_id,
            String::new(),
            String::new(),
            Self::gift_content(&gift_name, count, diamond),
        )
        .with_timestamp(Self::message_timestamp(0, create_time))
        .with_metadata("gift_id", serde_json::json!(gift_id))
        .with_metadata("gift_name", serde_json::json!(gift_name))
        .with_metadata("gift_count", serde_json::json!(count))
        .with_metadata("price", serde_json::json!(diamond))
        .with_metadata("diamond_count", serde_json::json!(diamond))
        .with_metadata("name_source", serde_json::json!(name_source))
        .with_metadata("price_source", serde_json::json!(price_source))
        .with_metadata("sender_unknown", serde_json::json!(true));
        Some(DanmuItem::Message(danmu))
    }
}

impl DanmuProtocolFactory for DouyinDanmuProtocol {
    type Protocol = Self;

    fn platform(&self) -> &str {
        "douyin"
    }

    fn supports_url(&self, url: &str) -> bool {
        URL_REGEX.is_match(url)
    }

    fn extract_room_id(&self, url: &str) -> Option<String> {
        capture_group_1_owned(&URL_REGEX, url)
    }

    fn create_protocol(&self) -> Self::Protocol {
        #[allow(unused_mut)]
        let mut proto = Self::from_parts(self.client.clone(), self.cookies.clone());
        #[cfg(test)]
        {
            proto.im_fetch_url = self.im_fetch_url.clone();
        }
        proto
    }
}

impl DanmuProtocol for DouyinDanmuProtocol {
    fn use_http_client(&mut self, client: Client) {
        self.client = client;
    }

    fn cookies(&self) -> Option<String> {
        self.cookies.clone()
    }

    fn configure_connection(
        &mut self,
        cookies: Option<&str>,
        extras: Option<&HashMap<String, String>>,
    ) {
        if let Some(c) = cookies.map(str::trim).filter(|c| !c.is_empty()) {
            self.cookies = Some(c.to_string());
        }
        self.room_id = extras
            .and_then(|map| map.get("id_str"))
            .map(String::as_str)
            .map(str::trim)
            .filter(|id| Self::numeric_room_id(id))
            .map(str::to_owned);
        self.ttwid = None;
        self.heartbeat_interval = Duration::from_secs(HEARTBEAT_INTERVAL_SECS);
        self.seen.clear();
    }

    async fn websocket_url(&mut self, room_id: &str) -> Result<String> {
        let effective_room_id = self.room_id.as_deref().unwrap_or(room_id);
        self.heartbeat_interval = Duration::from_secs(HEARTBEAT_INTERVAL_SECS);
        self.ttwid = None;

        let fetched_ttwid_cookie = if self
            .cookies
            .as_deref()
            .is_some_and(|c| has_cookie(c, "ttwid"))
        {
            None
        } else {
            let ttwid = GlobalTtwidManager::ensure_global_ttwid(&self.client)
                .await
                .map_err(|e| DanmakuError::connection(format!("fetch Douyin ttwid: {e}")))?;
            let cookie = format!("ttwid={ttwid}");
            self.ttwid = Some(ttwid);
            Some(cookie)
        };

        let active_cookies =
            merge_cookie_headers(fetched_ttwid_cookie.as_deref(), self.cookies.as_deref());
        let user_id = Self::generate_user_unique_id();
        let handshake = self
            .fetch_im_handshake(effective_room_id, &user_id, active_cookies.as_deref())
            .await;
        if let Some(interval) = handshake.as_ref().and_then(|h| h.heartbeat_interval) {
            self.heartbeat_interval = interval;
        }

        Self::build_websocket_url(effective_room_id, &user_id, handshake)
    }

    fn headers(&self, _room_id: &str) -> HeaderMap {
        let mut headers = ws_headers_origin_ua(LIVE_DOUYIN_URL, DEFAULT_UA);
        // Caller cookies are merged over this by the connection runner, so a
        // user-provided ttwid still wins without duplicating the cookie.
        if let Some(ttwid) = self.ttwid.as_deref()
            && let Ok(mut value) = HeaderValue::from_str(&format!("ttwid={ttwid}"))
        {
            value.set_sensitive(true);
            headers.insert(header::COOKIE, value);
        }
        headers
    }

    async fn handshake_messages(&mut self, _room_id: &str) -> Result<Vec<Message>> {
        Ok(vec![])
    }

    fn heartbeat_message(&self) -> Option<Message> {
        Some(Message::Binary(Bytes::from_static(HEARTBEAT)))
    }

    fn heartbeat_interval(&self) -> Duration {
        self.heartbeat_interval
    }

    async fn decode_message(
        &mut self,
        message: &Message,
        _room_id: &str,
    ) -> Result<DanmuProtocolOutput> {
        let Message::Binary(data) = message else {
            if let Message::Text(text) = message {
                debug!("Received text message: {text}");
            }
            return Ok(DanmuProtocolOutput::default());
        };

        let (frame, response) = Self::decode_push_frame(data)?;
        let Some(response) = response else {
            if frame.payload_type == PAYLOAD_TYPE_CLOSE {
                let reason = Self::header_value(&frame, "close_reason").unwrap_or("");
                warn!(reason, "Douyin webcast socket closed by server");
                return Err(DanmakuError::connection(format!(
                    "Douyin webcast socket closed by server: {reason}"
                )));
            }
            return Ok(DanmuProtocolOutput::default());
        };

        let outbound =
            if response.need_ack && matches!(frame.payload_type.as_str(), PAYLOAD_TYPE_MSG | "") {
                let ack = Self::create_ack_packet(frame.log_id, response.internal_ext.into_bytes());
                vec![Message::Binary(ack)]
            } else {
                Vec::new()
            };

        Ok(DanmuProtocolOutput::new(
            self.parse_response_messages(&response.messages),
            outbound,
        ))
    }
}

/// Douyin danmu provider type alias.
pub type DouyinDanmuProvider = WebSocketDanmuProvider<DouyinDanmuProtocol>;

/// Creates a new Douyin danmu provider.
pub fn create_douyin_danmu_provider() -> DouyinDanmuProvider {
    WebSocketDanmuProvider::with_factory(DouyinDanmuProtocol::default(), None)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use flate2::{Compression, write::GzEncoder};

    use crate::extractor::platforms::douyin::douyin_proto::webcast::data as proto_data;
    use crate::test_support::{Reply, serve_in_order};

    use super::*;

    const CHAT_WIRE: &[u8] = &[
        0x0a, 7, 0x10, 1, 0x82, 1, 2, 8, 1, // common: msg_id=1, room.id=1
        0x12, 7, 8, 1, 0x1a, 3, b'b', b'o', b'b', // user: id=1, nickname=bob
        0x1a, 2, b'h', b'i', // content=hi
    ];

    fn gzip_bytes(raw: &[u8]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(raw).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn decode_chat_with_room_metadata_on_one_mib_stack() {
        // Wire fixture, not generated message constructors: constructing the
        // large unboxed Common/Room tree could overflow before reaching decode.
        let output = std::thread::Builder::new()
            .name("douyin-chat-decode".into())
            // Match a normal Windows executable's stack budget. This also
            // prevents a larger test-runner stack from hiding the regression.
            .stack_size(1024 * 1024)
            .spawn(|| {
                let chat = proto::ChatMessage::decode(CHAT_WIRE).unwrap();
                assert_eq!(chat.encode_to_vec(), CHAT_WIRE);
                drop(chat);
                let response = proto::Response {
                    messages: vec![proto::Message {
                        method: "WebcastChatMessage".into(),
                        payload: CHAT_WIRE.to_vec(),
                        ..Default::default()
                    }],
                    internal_ext: "internal_src:dim|seq:7".into(),
                    need_ack: true,
                    ..Default::default()
                };
                let frame = proto::PushFrame {
                    log_id: 42,
                    payload_type: PAYLOAD_TYPE_MSG.into(),
                    payload: gzip_bytes(&response.encode_to_vec()),
                    ..Default::default()
                };
                tokio::runtime::Builder::new_current_thread()
                    .build()
                    .unwrap()
                    .block_on(async {
                        DouyinDanmuProtocol::default()
                            .decode_message(&Message::Binary(frame.encode_to_vec().into()), "room")
                            .await
                            .unwrap()
                    })
            })
            .unwrap()
            .join()
            .unwrap();
        let (items, outbound) = output.into_parts();
        let [DanmuItem::Message(message)] = items.as_slice() else {
            panic!("expected one chat message");
        };
        assert_eq!(message.id, "1");
        assert_eq!(message.user_id, "1");
        assert_eq!(message.username, "bob");
        assert_eq!(message.content, "hi");
        let [Message::Binary(ack)] = outbound.as_slice() else {
            panic!("expected an acknowledgement");
        };
        let ack = proto::PushFrame::decode(ack.clone()).unwrap();
        assert_eq!(ack.log_id, 42);
        assert_eq!(ack.payload_type, PAYLOAD_TYPE_ACK);
        // Raw UTF-8 bytes of internal_ext, not a protobuf StringValue wrapper.
        assert_eq!(ack.payload, b"internal_src:dim|seq:7");
    }

    #[tokio::test]
    async fn handles_uncompressed_mislabeled_non_msg_and_close_frames() {
        let mut protocol = DouyinDanmuProtocol::default();
        let response = proto::Response {
            messages: vec![proto::Message {
                method: "WebcastChatMessage".into(),
                payload: CHAT_WIRE.to_vec(),
                msg_id: 101,
                ..Default::default()
            }],
            need_ack: false,
            ..Default::default()
        };

        // Plain uncompressed protobuf bytes even when compress_type is mislabeled as gzip.
        let mislabeled = proto::PushFrame {
            log_id: 1,
            headers: vec![proto::PushHeader {
                key: "compress_type".into(),
                value: "gzip".into(),
            }],
            payload_type: PAYLOAD_TYPE_MSG.into(),
            payload: response.encode_to_vec(),
            ..Default::default()
        };
        let (items, outbound) = protocol
            .decode_message(&Message::Binary(mislabeled.encode_to_vec().into()), "room")
            .await
            .unwrap()
            .into_parts();
        assert_eq!(items.len(), 1);
        assert!(outbound.is_empty());

        // Re-delivery with the same msg_id is dropped.
        let redelivery = protocol
            .decode_message(&Message::Binary(mislabeled.encode_to_vec().into()), "room")
            .await
            .unwrap()
            .into_parts()
            .0;
        assert!(redelivery.is_empty());

        // Non-message control frames (with non-empty invalid protobuf bytes to exercise the
        // payload_type guard) and empty msg payloads are ignored cleanly.
        for frame in [
            proto::PushFrame {
                payload_type: "hb".into(),
                payload: vec![0xff, 0xff],
                ..Default::default()
            },
            proto::PushFrame {
                payload_type: PAYLOAD_TYPE_MSG.into(),
                payload: Vec::new(),
                ..Default::default()
            },
        ] {
            let (items, outbound) = protocol
                .decode_message(&Message::Binary(frame.encode_to_vec().into()), "room")
                .await
                .unwrap()
                .into_parts();
            assert!(items.is_empty());
            assert!(outbound.is_empty());
        }

        // Server close PushFrame triggers a connection error so the runner reconnects.
        let close = proto::PushFrame {
            payload_type: PAYLOAD_TYPE_CLOSE.into(),
            headers: vec![proto::PushHeader {
                key: "close_reason".into(),
                value: "kicked".into(),
            }],
            ..Default::default()
        };
        let err = protocol
            .decode_message(&Message::Binary(close.encode_to_vec().into()), "room")
            .await
            .unwrap_err();
        assert!(
            matches!(err, DanmakuError::Connection(ref msg) if msg.contains("kicked")),
            "err={err:?}"
        );
    }

    #[tokio::test]
    async fn im_fetch_handshake_supplies_push_server_cursor_heartbeat_and_encodes_query() {
        let im_resp = proto::Response {
            cursor: "t-123+4/5".into(),
            internal_ext: "internal_src:dim|seq=1+2".into(),
            heartbeat_duration: 15,
            push_server: "wss://webcast100-ws-web-lf.douyin.com/webcast/im/push/v2/".into(),
            ..Default::default()
        };
        let (base, captured) = serve_in_order(vec![Reply::bytes(
            "200 OK",
            "application/protobuffer",
            im_resp.encode_to_vec(),
        )])
        .await;

        let mut protocol = DouyinDanmuProtocol::default().with_im_fetch_url(base);
        let extras = HashMap::from([("id_str".to_string(), "7717367058983389971".to_string())]);
        protocol.configure_connection(Some("ttwid=caller_ttwid; foo=bar"), Some(&extras));

        let ws_url =
            tokio::time::timeout(Duration::from_secs(5), protocol.websocket_url("cc520qaq"))
                .await
                .expect("local im/fetch timed out")
                .unwrap();

        assert_eq!(protocol.heartbeat_interval(), Duration::from_secs(15));
        // Caller already supplied ttwid, so headers() must not synthesize a duplicate Cookie.
        assert!(protocol.headers("cc520qaq").get(header::COOKIE).is_none());

        let parsed = Url::parse(&ws_url).unwrap();
        assert_eq!(parsed.scheme(), "wss");
        assert_eq!(parsed.host_str(), Some("webcast100-ws-web-lf.douyin.com"));
        assert_eq!(parsed.path(), "/webcast/im/push/v2/");
        // Raw '+' in query values would be decoded as spaces by the server.
        assert!(!parsed.query().unwrap().contains('+'));

        let query: HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(query["room_id"], "7717367058983389971");
        assert_eq!(query["host"], LIVE_DOUYIN_URL);
        assert_eq!(query["cursor"], "t-123+4/5");
        assert_eq!(query["internal_ext"], "internal_src:dim|seq=1+2");
        assert_eq!(query["signature"].len(), 16);

        let reqs = captured.lock().unwrap();
        assert_eq!(reqs.len(), 1);
        assert!(
            reqs[0]
                .to_ascii_lowercase()
                .contains("cookie: ttwid=caller_ttwid; foo=bar")
        );
        assert!(reqs[0].contains("room_id=7717367058983389971"));
    }

    #[tokio::test]
    async fn im_fetch_clamps_heartbeat_and_falls_back_on_untrusted_or_json_responses() {
        let untrusted = proto::Response {
            heartbeat_duration: u64::MAX, // signed -1 on wire
            push_server: "wss://evil.example.com/webcast/im/push/v2/".into(),
            push_server_v2: "ws://webcast100-ws-web-hl.douyin.com/webcast/im/push/v2/".into(),
            ..Default::default()
        };
        let (base, _) = serve_in_order(vec![
            Reply::bytes(
                "200 OK",
                "application/protobuffer",
                untrusted.encode_to_vec(),
            ),
            Reply::json("200 OK", r#"{"data":[],"status_code":0}"#),
        ])
        .await;

        let mut protocol =
            DouyinDanmuProtocol::with_cookies("ttwid=caller_ttwid").with_im_fetch_url(base);

        for case in ["untrusted_push_server_and_negative_hb", "json_fallback"] {
            let ws_url = tokio::time::timeout(
                Duration::from_secs(5),
                protocol.websocket_url("7717367058983389971"),
            )
            .await
            .expect("local im/fetch timed out")
            .unwrap();

            assert_eq!(
                protocol.heartbeat_interval(),
                Duration::from_secs(HEARTBEAT_INTERVAL_SECS),
                "{case}"
            );
            assert!(
                DOUYIN_WS_FALLBACK_URLS
                    .iter()
                    .any(|prefix| ws_url.starts_with(prefix)),
                "{case}: expected fallback URL, got {ws_url}"
            );
            let parsed = Url::parse(&ws_url).unwrap();
            let query: HashMap<_, _> = parsed.query_pairs().into_owned().collect();
            assert_eq!(query["room_id"], "7717367058983389971", "{case}");
            assert!(!query.contains_key("cursor"), "{case}");
        }

        assert_eq!(DouyinDanmuProtocol::clamp_heartbeat_interval(0), None);
        assert_eq!(
            DouyinDanmuProtocol::clamp_heartbeat_interval(5),
            Some(Duration::from_secs(HEARTBEAT_INTERVAL_SECS))
        );
        assert_eq!(
            DouyinDanmuProtocol::clamp_heartbeat_interval(9999),
            Some(Duration::from_secs(MAX_HEARTBEAT_INTERVAL_SECS))
        );
    }

    /// Real integration test - connects to an actual Douyin live room.
    ///
    /// Set `DOUYIN_LIVE_URL` (e.g. `https://live.douyin.com/<web_rid>`) or `DOUYIN_ROOM_ID`
    /// and run with:
    /// `cargo test --locked -p platforms-parser --lib douyin::danmu::tests::test_real_connection -- --ignored --nocapture`
    #[tokio::test]
    #[ignore] // Requires network access and a live room
    async fn test_real_connection() {
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::connect_async;
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;

        let _ = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::DEBUG)
            .try_init();

        let room_id = if let Ok(url) = std::env::var("DOUYIN_LIVE_URL") {
            use crate::extractor::platforms::douyin::Douyin;
            use crate::extractor::platform_extractor::PlatformExtractor;

            let media = Douyin::new(url, default_client(), None, None)
                .extract()
                .await
                .expect("Failed to extract Douyin room");
            println!(
                "Extracted room: title={:?}, artist={:?}, is_live={}, extras={:?}",
                media.title, media.artist, media.is_live, media.extras
            );
            assert!(media.is_live, "Room is not currently live");
            media
                .extras
                .as_ref()
                .and_then(|e| e.get("id_str"))
                .cloned()
                .expect("Extracted live room missing id_str")
        } else {
            std::env::var("DOUYIN_ROOM_ID").unwrap_or_else(|_| "7592278867031231283".to_string())
        };

        let mut protocol = DouyinDanmuProtocol::default();
        let ws_url = protocol
            .websocket_url(&room_id)
            .await
            .expect("Failed to generate WebSocket URL");
        println!(
            "Connecting to: {ws_url}\nHeartbeat interval: {:?}",
            protocol.heartbeat_interval()
        );

        let mut request = ws_url
            .into_client_request()
            .expect("Failed to build request");
        for (name, value) in protocol.headers(&room_id) {
            if let Some(name) = name {
                request.headers_mut().insert(name, value);
            }
        }

        let (mut ws_stream, response) = connect_async(request).await.expect("Failed to connect");
        println!("Connected! Response: {:?}", response.status());

        let mut frame_count = 0usize;
        let mut ack_count = 0usize;
        let mut chat_count = 0usize;
        let max_frames = 10usize;
        let timeout = Duration::from_secs(30);

        let result = tokio::time::timeout(timeout, async {
            while let Some(msg_result) = ws_stream.next().await {
                match msg_result {
                    Ok(msg) => {
                        let output = protocol
                            .decode_message(&msg, &room_id)
                            .await
                            .expect("Failed to decode Douyin WS message");
                        let (items, outbound) = output.into_parts();
                        for frame in outbound {
                            ws_stream.send(frame).await.expect("Failed to send ACK");
                            ack_count += 1;
                        }
                        for item in items {
                            match item {
                                DanmuItem::Message(danmu) => {
                                    chat_count += 1;
                                    println!(
                                        "    [{}] {}: {}",
                                        danmu.timestamp, danmu.username, danmu.content
                                    );
                                }
                                DanmuItem::Control(control) => {
                                    println!("    [control] {control:?}");
                                }
                            }
                        }
                        if matches!(msg, Message::Binary(_)) {
                            frame_count += 1;
                            if frame_count >= max_frames {
                                break;
                            }
                        }
                    }
                    Err(e) => {
                        println!("Error receiving message: {e}");
                        break;
                    }
                }
            }
        })
        .await;

        println!("Result={result:?}, frames={frame_count}, acks={ack_count}, chats={chat_count}");
        assert!(
            frame_count > 0,
            "Should have received at least one binary frame"
        );
    }
    #[test]
    fn parses_every_supported_message_type_with_metadata() {
        // Generated Douyin messages are large; construct them on a wide stack.
        std::thread::Builder::new()
            .stack_size(64 * 1024 * 1024)
            .spawn(|| {
                let mut protocol = DouyinDanmuProtocol::default();
                let common = |msg_id: u64| {
                    Some(proto::Common {
                        msg_id,
                        create_time: 1_700_000_000_000,
                        ..Default::default()
                    })
                };
                let user = |id: u64, name: &str| {
                    Some(proto_data::User {
                        id,
                        nickname: name.to_string(),
                        ..Default::default()
                    })
                };
                let envelope = |method: &str, msg_id: u64, payload: Vec<u8>| proto::Message {
                    method: method.to_string(),
                    payload,
                    msg_id,
                    ..Default::default()
                };

                let like = proto::LikeMessage {
                    common: common(1),
                    count: 3,
                    total: 9,
                    user: user(10, "liker"),
                    ..Default::default()
                };
                let member = proto::MemberMessage {
                    common: common(2),
                    user: user(11, "joiner"),
                    action_description: "来了".to_string(),
                    member_count: 7,
                    ..Default::default()
                };
                let social = proto::SocialMessage {
                    common: common(3),
                    user: user(12, "follower"),
                    follow_count: 5,
                    ..Default::default()
                };
                let seq = proto::RoomUserSeqMessage {
                    common: common(4),
                    total_user: 2686,
                    total_user_str: "2686".to_string(),
                    popularity: 99,
                    ..Default::default()
                };
                let fansclub = proto::FansclubMessage {
                    common: common(5),
                    user: user(13, "clubber"),
                    content: "升级粉丝团".to_string(),
                    action: 2,
                    left_diamond: 3,
                    ..Default::default()
                };
                let room = proto::RoomMessage {
                    common: common(6),
                    content: "公告".to_string(),
                    room_message_type: 1,
                    ..Default::default()
                };
                let gift = proto::GiftMessage {
                    common: common(7),
                    user: user(14, "giver"),
                    count: 2,
                    gift: Some(proto_data::GiftStruct {
                        id: 99,
                        name: "小心心".to_string(),
                        diamond_count: 5,
                        ..Default::default()
                    }),
                    ..Default::default()
                };
                let light_gift = proto::LightGiftMessage {
                    common: common(8),
                    count: 1,
                    gift_struct: Some(proto_data::GiftStruct {
                        id: 123,
                        ..Default::default()
                    }),
                    ..Default::default()
                };
                let hidden_stats = proto::RoomStatsMessage {
                    common: common(9),
                    is_hidden: true,
                    ..Default::default()
                };
                let messages = vec![
                    envelope("WebcastLikeMessage", 1, like.encode_to_vec()),
                    envelope("WebcastMemberMessage", 2, member.encode_to_vec()),
                    envelope("WebcastSocialMessage", 3, social.encode_to_vec()),
                    envelope("WebcastRoomUserSeqMessage", 4, seq.encode_to_vec()),
                    envelope("WebcastFansclubMessage", 5, fansclub.encode_to_vec()),
                    envelope("WebcastRoomMessage", 6, room.encode_to_vec()),
                    envelope("WebcastGiftMessage", 7, gift.encode_to_vec()),
                    envelope("WebcastLightGiftMessage", 8, light_gift.encode_to_vec()),
                    envelope("WebcastRoomStatsMessage", 9, hidden_stats.encode_to_vec()),
                ];
                let items = protocol.parse_response_messages(&messages);
                let messages: Vec<DanmuMessage> = items
                    .into_iter()
                    .filter_map(|item| match item {
                        DanmuItem::Message(message) => Some(message),
                        DanmuItem::Control(_) => None,
                    })
                    .collect();

                let types: Vec<DanmuType> = messages.iter().map(|m| m.message_type).collect();
                assert_eq!(
                    types,
                    vec![
                        DanmuType::Like,
                        DanmuType::UserJoin,
                        DanmuType::Follow,
                        DanmuType::Stats,
                        DanmuType::FansClub,
                        DanmuType::RoomInfo,
                        DanmuType::Gift,
                        DanmuType::Gift,
                    ]
                );

                assert_eq!(messages[0].username, "liker");
                assert_eq!(messages[0].content, "点赞 x3");
                assert_eq!(messages[0].metadata.as_ref().unwrap()["like_total"], 9);
                assert_eq!(messages[0].timestamp.as_millisecond(), 1_700_000_000_000);

                assert_eq!(messages[1].content, "来了");
                assert_eq!(messages[2].content, "关注了主播");
                assert_eq!(messages[3].content, "在线 2686");
                assert_eq!(messages[4].content, "升级粉丝团");
                assert_eq!(messages[5].content, "公告");

                let gift = &messages[6];
                assert_eq!(gift.content, "小心心 x2 (5抖币)");
                let meta = gift.metadata.as_ref().unwrap();
                assert_eq!(meta["gift_name"], "小心心");
                assert_eq!(meta["gift_count"], 2);
                assert_eq!(meta["price"], 5);
                assert_eq!(meta["name_source"], "message");

                let light = &messages[7];
                assert_eq!(light.content, "礼物#123 x1");
                assert_eq!(light.username, "");
                let meta = light.metadata.as_ref().unwrap();
                assert_eq!(meta["gift_name"], "礼物#123");
                assert_eq!(meta["name_source"], "id-fallback");
                assert_eq!(meta["price_source"], "unknown");
                assert_eq!(meta["sender_unknown"], true);
            })
            .expect("spawn test thread")
            .join()
            .expect("test thread panicked");
    }
}
