# sentry-notifications（通知系统）

Sentry 的通知功能切片：**事件接收 → 渠道订阅匹配 → 渲染/本地化 → 投递（重试/熔断/死信）→ 事件日志/前端展示**。核心是独立 Rust crate `srec-notify`，外加 API 路由、SQLite 模型/迁移、运行时事件桥接与 Web 通知页面。

> Sentry 产品面只开放 **Telegram / Email** 两个渠道与 **4 类事件**：
> `stream_online`（开播）、`download_completed`（录制完成）、`download_error`（下载错误）、`pipeline_failed`（后处理失败）。
> `srec-notify` crate 内仍保留上游的 Discord/Gotify/Webhook/Web Push 模块以兼容历史数据与测试，但 API 层 `SUPPORTED_CHANNEL_TYPES` 与 `SENTRY_EVENT_TYPES` 会拒绝其它渠道/事件。

## 功能要点

- **渠道**：Telegram Bot（发送消息/预览/实体）、Email（SMTP + TLS，默认最低优先级 Normal）。
- **订阅**：每个渠道按事件订阅；新建渠道默认订阅上述 4 类事件；`PUT /api/notifications/channels/{id}/subscriptions` 只接受这 4 类（别名归一化）。
- **去重**：同一会话/任务事件在 60 秒窗口内重复投递被抑制（`NotificationEvent::dedup_key` + `NotificationService::is_duplicate_event`）。
- **可靠投递**：指数退避重试、渠道熔断、死信队列（内存 + DB）、持久化事件日志（`notification_event_log`）、渠道级代理路由（保存的 proxy 或继承）。
- **渲染/本地化**：事件渲染模板与 `locales/en.yml`、`locales/zh-CN.yml`（`RUST_SREC_LOCALE` 决定邮件/Telegram 文案语言）；Telegram 支持消息实体/预览卡片。
- **运行时接入**：
  - 监控 outbox：`OutboxEvent::StreamOnline` → `NotificationOutboxDrainer` → `NotificationEvent::StreamOnline`。
  - `services/notification_bridge.rs`：下载器/管道事件 → `DownloadCompleted` / `DownloadError` / `PipelineFailed` 等。
  - 健康/凭据/GPU 监控等 `RuntimeAlert` 通过 `RuntimeAlertSink` 进入通知服务。
- **前端**：通知渠道管理页（`/notifications`）与事件日志页（`/notifications/events`）；渠道表单默认 Telegram，支持测试发送与订阅管理。

## 包内容

| 路径 | 来源 | 说明 |
| --- | --- | --- |
| `backend/srec-notify/` | `src/rust-srec/crates/srec-notify/` | 完整 crate：`Cargo.toml`、`src/`、`locales/{en,zh-CN}.yml`；包含 `channels/`（telegram/email/http + 上游兼容渠道）、`events/`（事件定义、catalog、render、presentation、测试）、`service/`（registry/delivery/ingress/listeners/outbox/web_push 队列/死信）、`outbox_drainer`、`web_push` |
| `backend/api/notifications_route.rs` | `rust-srec/crates/srec-api/src/api/routes/notifications.rs` | `/api/notifications` 路由：渠道 CRUD、订阅、event-types、events 日志、test、instances、web-push（保留兼容）；Sentry 渠道/事件白名单常量 |
| `backend/api/notification_queries.rs` | `rust-srec/crates/srec-api/src/api/queries/notifications.rs` | 事件日志/订阅查询 CQRS 读侧 |
| `backend/db/notification_model.rs` | `rust-srec/crates/srec-sqlite/src/models/notification.rs` | `NotificationChannelDbModel`、`NotificationEventLogDbModel`、`ChannelType` 等数据库模型 |
| `backend/db/notification_repository.rs` | `rust-srec/crates/srec-sqlite/src/repositories/notification.rs` | 渠道/订阅/事件日志/死信/outbox 的 `NotificationRepository` SQLit 实现 |
| `backend/notification_bridge.rs` | `rust-srec/src/services/notification_bridge.rs` | 运行时事件桥：下载/管道/监控事件 → `NotificationEvent`（含 `stream_online` outbox 消费接线） |
| `backend/migrations/` | `rust-srec/migrations/` 下相关迁移 | `notification_channel`/`notification_subscription`/`notification_dead_letter`/`notification_event_log`/`monitor_event_outbox`/`web_push_subscription` 建表及后续变更（proxy route、presentation、outbox set null、retention 等） |
| `frontend/src/components/notifications/` | `rust-srec/frontend/src/components/notifications/` | 渠道卡片/表单（Telegram/Email 表单、默认值、测试）、订阅管理、事件卡片/图标/内容预览、浏览器通知监听（保留兼容）与测试 |
| `frontend/src/routes/_authed/_dashboard/notifications/` | 同名前端路由 | `/notifications` 渠道页、`/notifications/events` 事件日志页 |
| `frontend/src/api/schemas/notifications.ts` | 同名前端 schema | 通知渠道/事件类型/事件日志/Web Push 的 zod schema |
| `frontend/src/server/functions/notifications.ts` | 同名 server functions | 前端到 `/api/notifications/*` 的 SSR server functions（含 `SUPPORTED_CHANNELS = Telegram/Email`） |
| `backend/WIRING.md` | — | 主工程接线点（容器、AppState、路由、事件源、前端入口） |
| `MANIFEST.md` | — | 快照来源与清单 |

## 数据流

```text
监控/下载/管道/健康事件
  ├─ monitor outbox (OutboxEvent::StreamOnline) → NotificationOutboxDrainer
  ├─ services/notification_bridge.rs (DownloadCompleted/DownloadError/PipelineFailed ...)
  └─ RuntimeAlertSink (凭证/磁盘/GPU 等)
        ↓  NotificationEvent
NotificationService（notify → 60s dedup_key 去重 → 订阅匹配 subscribed_targets_for）
        ↓  ingress/dispatch queue（有界队列 + 持久化 outbox 行）
Channel delivery（Telegram Bot API / SMTP，带 proxy_route、重试、熔断）
        ↓  结果写 notification_event_log / dead_letter / outbox 状态
API /api/notifications/*  +  前端 /notifications 页面（渠道、订阅、测试、事件日志）
```

## 关键接口（`/api/notifications`）

- `GET /event-types`：仅返回 Sentry 4 类事件元数据
- `GET /events`：事件日志分页（可按渠道/事件类型筛选）
- `GET /channels`、`POST /channels`、`GET/PUT/DELETE /channels/{id}`：渠道 CRUD（只允许 `Telegram` / `Email`）
- `GET/PUT /channels/{id}/subscriptions`：订阅查询/替换（仅 4 类事件）
- `POST /channels/{id}/test`：测试投递
- `GET /instances`：当前运行渠道实例状态
- `GET /web-push/*`：保留兼容接口（Sentry 前端已不提供 Web Push 配置入口）

渠道设置 JSON（`settings`）：
- Telegram：`bot_token`、`chat_id`（可带 `thread_id` 等上游兼容字段）、`min_priority`、`locale`、`enabled`
- Email：`smtp_host`、`smtp_port`、`username`、`password`、`from_address`、`to_addresses[]`、`use_tls`、`min_priority`（默认 Normal=5）、`locale`、`enabled`

## 主工程接线点

1. **Workspace/Cargo**：`srec-notify = { path = "rust-srec/crates/srec-notify" }`，被 `srec-api`、根 `rust-srec` 依赖；`rust-srec/src/lib.rs` 中 `pub use srec_notify as notification;`，`backend.rs` 转出 `NotificationEvent/NotificationPriority`。
2. **容器与状态**：`services/container/builder.rs` 构造 `SqlxNotificationRepository`、`NotificationService`（含 `with_repository`/`with_web_push_service`/`reload_from_db`），`services/container.rs` 持有并暴露给 `AppState`（`srec-api/src/api/server.rs` 的 `notification_repository`、`notification_service`、`web_push_service`）。
3. **路由**：`srec-api/src/api/routes.rs` `.nest("/api/notifications", notifications::router())`；`api/queries/notifications.rs` 读侧。
4. **事件源**：
   - `srec-recorder/src/recorder/store/ops.rs` 写 `OutboxEvent::StreamOnline`；`srec-notify/src/outbox_drainer.rs::outbox_event_to_notification` 转为 `NotificationEvent::StreamOnline` 确保单次结算。
   - `rust-srec/src/services/notification_bridge.rs` 把 `DownloadCompleted`/`DownloadError`/`PipelineFailed` 等映射为通知事件并监听 `PipelineEvent` 等广播。
   - `services/container/health.rs`（磁盘不足等）、`srec-api/src/metrics/gpu_health.rs` 等通过 `RuntimeAlertSink` 投递。
5. **去重**：`srec-notify/src/events.rs::dedup_key()` 为 `stream_online`/`download_completed`/`download_error`/`pipeline_failed` 生成稳定 key；`service.rs` `DEDUPE_WINDOW_SECS = 60` + `is_duplicate_event` 在 `notify_admitted` 前抑制重复。
6. **配置**：渠道与订阅存 `notification_channel`/`notification_subscription`；渠道变更后 API 调 `NotificationService::reload_from_db`。
7. **前端**：导航 `/notifications`（`routes/_authed/_dashboard/notifications/index.lazy.tsx`）与 `/notifications/events`；server functions 位于 `server/functions/notifications.ts`；schema 位于 `api/schemas/notifications.ts`。

详见 `backend/WIRING.md`。

## 验证

在主仓库 `src/` 下：

```bash
cargo test --locked -p srec-notify --lib
cargo test --locked -p srec-api --lib notifications
cargo fmt --all -- --check
```

前端在主仓库 `src/rust-srec/frontend/`：

```bash
pnpm test src/components/notifications src/server/functions/notifications.test.ts
pnpm typecheck && pnpm lint && pnpm build
```

端到端（R4 已实测）：Telegram 渠道创建/测试与 3 类事件投递成功；本地模拟 SMTP 收到测试通知与 3 类事件；真实邮箱 SMTP 与 Bot Token 轮换由部署者配置。

## 已知边界

- `srec-notify` crate 保留上游 Discord/Gotify/Webhook/Web Push 实现与测试作为兼容层，但 Sentry API/UI 不暴露这些渠道；迁移历史数据仍可读取但不会再被投递。
- `pipeline_failed` 事件仍在白名单中，即使 Sentry 前端已不提供通用管道编辑器。
- `backend/srec-notify/Cargo.toml` 使用 workspace 继承字段（`version.workspace = true` 等）与 `srec-core`/`srec-sqlite` 路径依赖；独立构建需放回 rust-srec workspace 或补齐依赖版本。
- 渠道密钥（Bot Token、SMTP 密码）只存在数据库渠道设置中，不进日志；日志渲染/渠道模块内置脱敏测试。
