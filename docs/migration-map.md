---
name: "Sentry 历史迁移对照"
description: "archive/Sentry 历史文件到新位置的迁移对照；记录已提炼、待迁移、不迁移与待确认"
---

# 历史迁移对照表

来源：`archive/Sentry`（2026-09-27 最终快照）。

迁移执行：2026-12-14。源码迁入 `src/`（17M，排除依赖与运行数据）；前端依赖已在本机用 pnpm 11.11.0 重装。

基线切换（2026-12-14）：`src/` 已替换为上游 `rust-srec-v0.9.1`（41M）；v0.5.1 的迁移成果与构建产物保留在 `tmp/legacy-src-v051-20261214`，作为 Sentry 独有补丁的参考，不再作为主线。Sentry 独有改造（分时段轮询、礼物映射、预览、默认值）将按新架构重新移植。

原则：原始底本冻结、只读；按需迁移；业务逻辑原样保留，只调整结构与命名；迁移完成后新代码不得引用或软链到 `archive/`。

状态说明：

- 已提炼：内容已整理进新文档，原文保留在 `archive/` 作为对照。
- 待迁移：确认需要，进入 R1 后迁入。
- 不迁移：运行产物、依赖或缓存，不进入新工程。
- 待确认：是否需要、迁到何处尚未拍板。

| 历史位置 | 内容 | 新位置 | 状态 | 说明 |
| -------- | ---- | ------ | ---- | ---- |
| `_agent/ROADMAP.md` | 历史进度、已完成能力、验证记录 | `_pm/track.md` | 已提炼 | 历史里程碑不再沿用，能力清单作为迁移依据 |
| `_agent/agent_p.md` | 历史项目级规范 | `_pm/agents.md` | 已提炼 | 有效红线已并入，冲突处按新需求调整 |
| `_agent/contents_p.md` | 决策时间线与踩坑记录 | `_pm/log.md` | 已提炼 | 原文保留，供追溯 |
| `docs/PLAN.md` | 定位、架构、里程碑、踩坑 | `_pm/design.md`、`_pm/requirements.md` | 已提炼 | 按新需求重写，历史 P1–P5 作废 |
| `docs/reference-survey.md` | 三个参考项目调研 | `docs/reference-survey.md` | 已迁移 | 作为技术参考保留 |
| 项目根 `AGENTS.md` | 历史 Sentry 项目规范 | `_pm/agents.md` | 已提炼 | 上游同步策略、预览红线、60 秒下限已并入 |
| `src/` | Rust workspace（后端、crates、CLI、前端、Tauri 壳） | `src/` | 已迁移 | 排除 `node_modules`、`logs`、`*.log`、`.DS_Store`、`target` |
| `src/AGENTS.md` | Rust 工程与 Sentry 上下文规范 | `src/AGENTS.md` | 已迁移 | 随源码迁移，保留 |
| `src/rust-srec/src-tauri/` | Tauri 桌面壳 | `src/rust-srec/src-tauri/` | 待确认 | 桌面后置，首版不构建 |
| `src/rust-srec/frontend/node_modules/` | 前端依赖（829M） | — | 不迁移 | 迁入后重新 `pnpm install` |
| `src/rust-srec/frontend/src/` | Web 前端源码 | 同路径 | 已迁移 | 预览、历史、通知等页面基础 |
| `src/rust-srec/src/` | 后端源码 | 同路径 | 已迁移 | 调度、录制、弹幕、管道、通知 |
| `src/crates/platforms/` | 平台提取器（仅 douyin） | 同路径 | 已迁移 | 含签名、弹幕、礼物映射 |
| `src/rust-srec/Dockerfile`、`docker-compose.yml` | 容器基线 | 同路径 | 已迁移 | 已内置 ffmpeg，含 amd64/arm64 分支 |
| `src/rust-srec/docs/` | VitePress 文档站 | 同路径 | 待确认 | 是否保留取决于后续形态 |
| `src/.claude/`、`src/logs/`、`src/mesio.log.2026-09-22` | 本地工具配置与运行日志 | — | 不迁移 | 环境残留 |
| `tools/run-preview.sh` | 本地预览环境启动脚本 | `_agents/tools/run-preview.sh` | 已迁移 | 需按新端口与认证方式调整 |
| `tools/verify-danmu-ws.py` | 弹幕预览 WebSocket 验证 | `_agents/tools/verify-danmu-ws.py` | 已迁移 | 作为回归工具保留 |
| `run/output/` | 测试录像（641MB）与弹幕 XML | — | 不迁移 | 历史验证产物 |
| `run/preview/` | 测试数据库、日志、礼物缓存 | — | 不迁移 | 运行时数据 |
| `archive/DouyinLiveRecorder`、`Dy-Danmu`、`rust-srec` | 三个只读参考项目 | `archive/` 平铺 | 待确认 | `rust-srec` 副本已损坏，仅作文档参考 |
| git 历史（历史 commit） | 版本记录 | — | 不迁移 | `archive/Sentry` 中无 `.git`，历史不可恢复 |

## 迁移后校验

- `src/` 下不包含 `node_modules`、`target`、`logs`、`*.log`、`.DS_Store`。
- `cargo build --locked`、clippy、测试通过。
- `pnpm install && pnpm build` 通过。
- 全仓检索 `archive/`，确认无运行时引用或软链。
- 保留上游 `LICENSE` 与署名。
- 迁移产物以新的 `_pm/track.md` 状态为准，逐项勾选。
