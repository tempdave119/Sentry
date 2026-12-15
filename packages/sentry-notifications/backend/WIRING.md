# 主工程接线点（相对 `src/` 仓库路径）

快照基线：`802c3c0`。

## Crate 与依赖

| 位置 | 内容 |
| --- | --- |
| `rust-srec/crates/srec-notify/` | 通知核心 crate（本包 `backend/srec-notify/` 完整副本）；依赖 `srec-core`、`srec-sqlite` 及 workspace 依赖（lettre、reqwest、rust-i18n、sqlx 等） |
| `rust-srec/Cargo.toml` / `rust-srec/crates/srec-api/Cargo.toml` | `srec-notify = { workspace = true }` |
| `rust-srec/src/lib.rs` | `pub use srec_notify as notification;` |
| `rust-srec/src/backend.rs` | 转出 `NotificationEvent`、`NotificationPriority`；构造 `AppState` 时传入 `notification_repository`/`notification_service` |
| `rust-srec/crates/srec-sqlite/src/models/notification.rs` / `repositories/notification.rs` | 数据库模型与 `NotificationRepository`（本包 `backend/db/`） |

## 服务装配

| 位置 | 内容 |
| --- | --- |
| `rust-srec/src/services/container/builder.rs` | 创建 `SqlxNotificationRepository`、`WebPushService::from_env`、`NotificationService::with_repository(NotificationServiceConfig::default(), ...)`；`with_web_push_service`、`reload_from_db`、`start_web_push_worker`；注入 `RuntimeAlertSink` |
| `rust-srec/src/services/container.rs` | 持有 `notification_service`、`notification_repository`、`web_push_service`，提供 `notification_service()` 访问器；配置热更新时 `reload_from_db` |
| `rust-srec/crates/srec-api/src/api/server.rs` | `AppState` 字段 `notification_repository`、`notification_service`、`web_push_service`（`with_web_push_service`） |
| `rust-srec/crates/srec-api/src/api/routes.rs` | `.nest("/api/notifications", notifications::router())`（在鉴权层内） |
| `rust-srec/crates/srec-api/src/api/openapi.rs` / `models.rs` / `schemas.rs` | 通知相关 DTO 与路径注册 |

## API 路由（`routes/notifications.rs`）

- `SUPPORTED_CHANNEL_TYPES = [Telegram, Email]`、`SENTRY_EVENT_TYPES = [stream_online, download_completed, download_error, pipeline_failed]`
- 路由：`/event-types`、`/events`、`/web-push/public-key|subscriptions|subscribe|unsubscribe`（兼容保留）、`/channels`（GET/POST）、`/channels/{id}`（GET/PUT/DELETE）、`/channels/{id}/subscriptions`（GET/PUT）、`/channels/{id}/test`（POST）、`/instances`（GET）
- 新建渠道默认订阅 4 类事件；`update_subscriptions` 对白名单外事件返回校验错误；渠道写入后 `reload_channels()` 调 `NotificationService::reload_from_db`
- 查询读侧：`srec-api/src/api/queries/notifications.rs`（`list_events`、`list_channels` 等）

## 事件进入通知服务

| 事件 | 来源 | 入口 |
| --- | --- | --- |
| `stream_online` | `srec-recorder/src/recorder/store/ops.rs` 写 `OutboxEvent::StreamOnline` | `srec-notify/src/outbox_drainer.rs`（`NotificationOutboxDrainer` / `outbox_event_to_notification`）保证每场直播单次结算 |
| `download_completed` / `download_error` | `srec-recorder/src/downloader/manager.rs` / `manager/attempt.rs` 等发出 `DownloadManagerEvent` | `rust-srec/src/services/notification_bridge.rs` 的 `DownloadEvent` 映射 |
| `pipeline_failed`（及 started/completed 等兼容事件） | `PipelineEvent` / `DagScheduler` | `notification_bridge.rs::PipelineEvent` 映射；`PipelineEvent::Failed` → `NotificationEvent::PipelineFailed` |
| 凭证/磁盘/GPU/队列等告警 | `services/container/health.rs`、`srec-api/src/metrics/gpu_health.rs` 等 | `RuntimeAlertSink`（`service.rs` 的 `RuntimeAlert` 转 `NotificationEvent` 逻辑） |
| 系统启动/关闭 | `rust-srec/src/server.rs` | `NotificationEvent::SystemStartup/SystemShutdown` |

## 去重与投递

- `srec-notify/src/events.rs::NotificationEvent::dedup_key()`：`stream_online:{streamer}:{session}`、`download_completed:{streamer}:{session}`、`download_error:{streamer}:{session}:{recoverable}:{message}`、`pipeline_failed:{job_id}:{job_type}:{message}`；其他事件返回 `None`。
- `srec-notify/src/service.rs`：`DEDUPE_WINDOW_SECS = 60`；`notify()` → `is_duplicate_event` 检查（`notify_admitted` 前抑制/记录），有界调度队列 + 持久化 outbox + 重试/熔断 + 死信；`service/registry.rs` 根据 DB 渠道/订阅构建 `RuntimeChannel`（按 `min_priority` 与订阅过滤；`stream_online` 单独 handoff 逻辑）。
- 渠道实现：`channels/telegram.rs`（Bot API、entities、live_card、media、脱敏测试）、`channels/email.rs`（lettre SMTP、默认最低优先级 Normal）、`channels/http.rs` 共享 HTTP 助手。

## 数据库迁移（`migrations/`）

- `20250920193717_initial_schema.sql`：`notification_channel`、`notification_subscription`、`notification_event_log`、`notification_dead_letter`、`monitor_event_outbox`、`web_push_subscription` 等表与索引（本包按原样包含）。
- `20261121120000_notification_channel_proxy_route.sql`：渠道 `proxy_route` 列。
- `20261124120000_monitor_event_outbox_set_null.sql`：删除 streamer 时 outbox 外键置空。
- `20261204120000_notification_presentation.sql`：事件展示字段。
- 其余匹配 `notification` 的迁移（retention 列、event_hooks 清理、订阅清理等）按原仓库顺序一并包含，需按版本顺序应用。

## 前端入口

- 路由：`rust-srec/frontend/src/routes/_authed/_dashboard/notifications/index.lazy.tsx`（渠道页）、`events.lazy.tsx`（事件日志页）、`events.tsx`（search 校验）。
- 组件：`components/notifications/channel-card.tsx`、`channel-form.tsx`（默认 Telegram；内部保留上游 Discord/Gotify/Webhook 表单实现但 Sentry API 会拒绝创建）、`subscription-manager.tsx`、`events/*`、`browser-notification-listener.tsx`（兼容保留）；`forms/telegram-form.tsx`、`email-form.tsx`、`telegram-preview.tsx`。
- 数据层：`server/functions/notifications.ts`（`listEventTypes/listChannels/createChannel/updateChannel/deleteChannel/getSubscriptions/updateSubscriptions/testChannel/listEvents`）、`api/schemas/notifications.ts`。
- 导航：`components/layout/app-sidebar.tsx` 系统组 `Notifications` → `/notifications`。
