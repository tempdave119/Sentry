# MANIFEST — sentry-notifications

- Package version: 0.1.0
- Snapshot commit: `802c3c0` (2026-12-15)
- Snapshot source root: `src/` in Sentry repository (`tempdave119/Sentry`)

| Package path | Source path (relative to `src/`) |
| --- | --- |
| `backend/srec-notify/` | `rust-srec/crates/srec-notify/`（Cargo.toml、src/、locales/ 完整复制） |
| `backend/api/notifications_route.rs` | `rust-srec/crates/srec-api/src/api/routes/notifications.rs` |
| `backend/api/notification_queries.rs` | `rust-srec/crates/srec-api/src/api/queries/notifications.rs` |
| `backend/db/notification_model.rs` | `rust-srec/crates/srec-sqlite/src/models/notification.rs` |
| `backend/db/notification_repository.rs` | `rust-srec/crates/srec-sqlite/src/repositories/notification.rs` |
| `backend/notification_bridge.rs` | `rust-srec/src/services/notification_bridge.rs` |
| `backend/migrations/*.sql` | `rust-srec/migrations/` 下与 notification/outbox 相关的 9 个迁移文件（保留原文件名） |
| `frontend/src/components/notifications/**` | `rust-srec/frontend/src/components/notifications/` |
| `frontend/src/routes/_authed/_dashboard/notifications/**` | `rust-srec/frontend/src/routes/_authed/_dashboard/notifications/` |
| `frontend/src/api/schemas/notifications.ts` | `rust-srec/frontend/src/api/schemas/notifications.ts` |
| `frontend/src/server/functions/notifications.ts` | `rust-srec/frontend/src/server/functions/notifications.ts` |
| `README.md`, `backend/WIRING.md`, `MANIFEST.md` | 本包新增说明 |

说明：快照用于交接/移植参考；主仓库源文件继续演进时请以主仓库为准并重新生成本包。
