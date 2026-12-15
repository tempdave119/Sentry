# 集成接线点（相对 `src/` 仓库路径）

快照基线：`802c3c0`。新增 `poll_windows` 功能涉及以下位置：

## 后端 Rust

| 文件 | 作用 |
| --- | --- |
| `rust-srec/crates/srec-core/src/domain/value_objects/poll_schedule.rs` | 领域类型与解析/校验/时段计算（已完整复制到 `rust/poll_schedule.rs`） |
| `rust-srec/crates/srec-core/src/domain/value_objects.rs` | `mod poll_schedule; pub use poll_schedule::{MIN_POLL_INTERVAL_SECS, PollSchedule, PollScheduleError, PollWindow};` |
| `rust-srec/migrations/20261214140000_add_global_poll_windows.sql` | `ALTER TABLE global_config ADD COLUMN poll_windows TEXT;` |
| `rust-srec/crates/srec-sqlite/src/models/...`（GlobalConfigDbModel） | `poll_windows: Option<String>` 查询/写入字段 |
| `rust-srec/crates/srec-api/src/api/models.rs` | `GlobalConfigResponse.poll_windows: Option<String>`、`UpdateGlobalConfigRequest.poll_windows: Option<serde_json::Value>` |
| `rust-srec/crates/srec-api/src/api/routes/config.rs` | `update_global_config` 校验：`Null` 清空；字符串走 `PollSchedule::from_stored_str`；数组/对象走 `serde_json::from_value::<PollSchedule>`；其它类型 400 |
| `rust-srec/crates/srec-api/src/api/routes/streamers.rs` | `validate_streamer_poll_windows` 校验 `streamer_specific_config.poll_windows`（422），在 create/update 调用 |
| `rust-srec/crates/srec-recorder/src/config/resolver.rs` | 全局层解析 `global_config.poll_windows` → `GlobalConfigLayer.poll_schedule`；非法值告警并回退空计划 |
| `rust-srec/crates/srec-recorder/src/config/merged.rs` | `MergedConfig.poll_schedule`、`ConfigLayer.poll_schedule: Option<PollSchedule>`、主播 `streamer_specific_config.poll_windows` 解析并覆盖全局 |
| `rust-srec/crates/srec-recorder/src/config/backup.rs` | 备份配置 DTO 的 `poll_windows: Option<String>`（导出/导入同步） |
| `rust-srec/crates/srec-recorder/src/recorder/ports.rs` | `ResolvedActorConfig.poll_schedule`，由合并配置传入 actor |
| `rust-srec/crates/srec-recorder/src/recorder/fsm/schedule.rs` | 核心调度接入（已完整复制到 `rust/schedule.rs`）：`effective_poll_interval_ms_at`、`scheduled_deadline`、`local_time_of_day_secs`；`effective_poll_interval_ms_at` 仅在正常检测（非 offline-grace、非 error 状态、schedule 非空）时应用时段间隔；`scheduled_deadline` 用 `next_boundary_secs` 钳制到时段边界 |
| `rust-srec/crates/srec-recorder/src/recorder/fsm/schedule.rs::poll_schedule_tests` | 时段优先级/边界/回退/错误状态不被调慢的单元测试 |

## 前端

| 文件 | 作用 |
| --- | --- |
| `rust-srec/frontend/src/components/config/global/network-system-card.tsx` | 全局设置「检测与网络」：基准 Streamer Check / Offline Check / Offline Detection Count + `poll_windows` Textarea（copy 在 `frontend/network-system-card.tsx`） |
| `rust-srec/frontend/src/components/config/shared/monitoring-check-card.tsx` | 主播监测卡片：`poll_windows` 覆盖字段（`showPollSchedule` 时显示；空则继承全局；copy 在 `frontend/monitoring-check-card.tsx`） |
| `rust-srec/frontend/src/api/schemas/system.ts` | `GlobalConfigSchema` / 写入 schema 的 `poll_windows: z.string().nullable().optional()` |
| `rust-srec/frontend/src/api/schemas/streamer.ts` | Streamer schema 与 `streamer_specific_config` 的 `poll_windows: z.string().nullable().optional()` |
| `rust-srec/frontend/src/routes/_authed/_dashboard/config/global.lazy.tsx` | 全局设置表单的受影响字段列表包含 `poll_windows`（重置/脏检查） |
| `rust-srec/frontend/src/server/functions/config.ts` / `streamers.ts` | 透传 `PATCH /api/config/global`、`POST/PUT /api/streamers` 的 `poll_windows` 字段（无需额外转换） |

## 数据流

```text
前端（全局 / 主播卡片）
  → PATCH /api/config/global 或 POST/PUT /api/streamers
  → API 校验 PollSchedule（400/422）
  → SQLite global_config.poll_windows / streamer_specific_config JSON
  → config/resolver + config/merged 解析成 PollSchedule 合并层（主播 > 全局）
  → recorder/ports ResolvedActorConfig.poll_schedule
  → fsm/schedule：effective_poll_interval_ms_at(now_secs) 取时段间隔；
    scheduled_deadline 用 next_boundary_secs 钳制切点
  → 调度器下一次检测（±10% jitter，切点提前唤醒）
```

## 接入一个干净 Rust-Srec 基线时的最小步骤

1. 复制 `rust/poll_schedule.rs` 到 `srec-core` 领域层并在 `value_objects.rs` 导出。
2. 执行 `rust/migrations/20261214140000_add_global_poll_windows.sql` 并给全局配置模型/DTO/备份加字段。
3. 在 `routes/config.rs` 与 `routes/streamers.rs` 加写入校验（参考上面的语义）。
4. 在 `config/merged.rs`/`resolver.rs`/`ports.rs` 把 `PollSchedule` 拼进合并配置并传给 actor。
5. 把 `rust/schedule.rs` 中 `effective_poll_interval_ms_at` 和 `scheduled_deadline` 的逻辑接入调度计算。
6. 前端两个卡片加 `poll_windows` 文本框，schema 加可空字符串字段。
