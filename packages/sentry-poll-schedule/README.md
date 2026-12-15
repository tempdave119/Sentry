# sentry-poll-schedule（分时段开播检测）

Sentry 在 Rust-Srec 基础上增加的能力：把「固定检测间隔」升级为「按每天时间段设置不同检测间隔」，类似计划任务。

例：**9:00–14:00 每 30 分钟检测一次，其它时间每 5 分钟一次**。
- `streamer_check_delay_ms`（基准 Streamer Check）= `300000`（5 分钟）
- `poll_windows` = `09:00-14:00=1800`（时段内 1800 秒 = 30 分钟，时段外回退到基准 5 分钟）

## 规则

- 格式：`HH:MM-HH:MM=秒数`，多个时段用英文逗号分隔，空格忽略。
  - 例：`09:00-14:00=1800`
  - 全天显式写法：`00:00-09:00=300, 09:00-14:00=1800, 14:00-24:00=300`
- 开始时间包含、结束时间不包含（`09:00-14:00` 到 14:00 结束）；`24:00` 表示当天结束。
- 跨零点：`22:00-06:00=1800` 表示 22:00–次日 06:00。
- 下限：时段间隔必须 ≥ 60 秒（低于则配置被拒绝：全局 PATCH 返回 400，主播配置返回 422）。
- 不允许时段重叠（配置期直接拒绝，避免「先命中者胜」的反直觉行为）。
- 未命中任何时段 → 回退到基准检测间隔（`streamer_check_delay_ms`，即 Rust-Srec 原有字段）。
- 离线确认（`offline_check_delay_ms`）和错误退避不受分时段影响，仍使用原有安全间隔。
- 边界钳制：定时器不会跨过时段切点；例如深夜 30 分钟间隔在 09:00 切到 30 分钟/或 5 分钟时，会在 09:00 边界提前唤醒，不等待旧间隔走完。
- 优先级：主播级 `streamer_specific_config.poll_windows` > 全局 `global_config.poll_windows` > 基准间隔。
- 存储形态：
  - 全局：`global_config.poll_windows TEXT`（迁移 `20261214140000_add_global_poll_windows.sql`；`NULL`/空串表示不分时段）。
  - 主播：`streamer_specific_config` JSON 中的 `poll_windows` 字段（留空/null 继承全局）。
  - 解析兼容紧凑字符串、JSON 数组/对象和 JSON 字符串（`PollSchedule::from_stored_str` / `Deserialize`）。

## 包内容

| 路径 | 来源 | 说明 |
| --- | --- | --- |
| `rust/poll_schedule.rs` | `src/rust-srec/crates/srec-core/src/domain/value_objects/poll_schedule.rs` | 核心算法：`PollWindow`/`PollSchedule`、解析（紧凑串/JSON）、校验（60s 下限、重叠拒绝、跨零点）、`resolve_interval_secs`、`next_boundary_secs` 及单元测试 |
| `rust/schedule.rs` | `src/rust-srec/crates/srec-recorder/src/recorder/fsm/schedule.rs` | 调度接入：`effective_poll_interval_ms_at`（时段命中取时段间隔，离线确认/错误退避保持原间隔）、`scheduled_deadline` 边界钳制、本地时间换算、调度数学与测试 |
| `rust/migrations/20261214140000_add_global_poll_windows.sql` | 同名迁移 | 给 `global_config` 增加 `poll_windows TEXT` 列 |
| `frontend/network-system-card.tsx` | `src/rust-srec/frontend/src/components/config/global/network-system-card.tsx` | 全局设置「检测与网络」中的 Streamer Check 基准间隔 + Detection Schedule 输入 |
| `frontend/monitoring-check-card.tsx` | `src/rust-srec/frontend/src/components/config/shared/monitoring-check-card.tsx` | 主播配置中的 Detection Schedule 覆盖字段（空继承全局） |
| `INTEGRATION.md` | — | 与 Rust-Srec 主工程的精确接线点（DTO、校验、配置合并、actor、备份、前端 schema） |
| `MANIFEST.md` | — | 快照来源与生成信息 |

## 主工程接线点（摘要）

1. **领域层**：`srec-core` 导出 `PollSchedule/PollWindow/MIN_POLL_INTERVAL_SECS`（`domain/value_objects.rs`）。
2. **数据库**：迁移添加 `global_config.poll_windows`；`GlobalConfigDbModel` 增加 `poll_windows: Option<String>`；备份 DTO（`srec-recorder/src/config/backup.rs`）同步字段以支持导出/导入。
3. **API**：
   - `GET /api/config/global` 返回字符串字段；`PATCH /api/config/global` 接受字符串 / JSON 数组或对象 / `null`（显式 `null` 清空），解析失败返回 400（`routes/config.rs`）。
   - `POST/PUT /api/streamers` 校验 `streamer_specific_config.poll_windows`，非法返回 422（`routes/streamers.rs::validate_streamer_poll_windows`）。
4. **配置解析/合并**：
   - `config/resolver.rs` 从全局配置读取并解析 `poll_windows`，非法时告警并回退为空计划（即基准间隔）。
   - `config/merged.rs` 支持主播层覆盖 `poll_schedule`；`recorder/ports.rs` 把 `poll_schedule` 放进 `ResolvedActorConfig`。
5. **调度器**：`recorder/fsm/schedule.rs::effective_poll_interval_ms_at` 在非短检测/非错误状态且时段命中时返回 `resolve_interval_secs(now_secs)*1000`；`scheduled_deadline` 用 `next_boundary_secs` 钳制下一次检测时间。
6. **前端**：`api/schemas/system.ts`（`GlobalConfigSchema` / 写入 schema）与 `api/schemas/streamer.ts` 包含 `poll_windows: string | null | undefined`；上述两个卡片负责编辑；`config/global.lazy.tsx` 的表单字段包含 `poll_windows`。

详细代码位置与行号见 `INTEGRATION.md`。

## 验证

在主仓库 `src/` 下：

```bash
cargo test --locked -p srec-core poll_schedule
cargo test --locked -p srec-recorder poll_schedule
cargo fmt --all -- --check
```

前端在主仓库 `src/rust-srec/frontend/`：

```bash
pnpm typecheck && pnpm lint && pnpm build
```

联调提示：保存全局/主播配置后，下一次检测会按当前时间命中时段；跨时段切点通过边界钳制在切点生效。JSON `null` 表示清空（不要用空字符串期望清空，接口两者都可解析为空计划）。

## 已知边界

- 仅按「每天本地时间」划分时段；不支持按星期/日期/节假日不同计划，也不支持秒级随机/多套计划表。
- 间隔单位是秒（界面输入为紧凑字符串，不是可视化时间表格）。
- 时段仅影响正常开播检测间隔；离线确认和错误退避始终走安全基准间隔，不能被调慢。
