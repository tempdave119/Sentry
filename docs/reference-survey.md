---
name: "Sentry 参考项目调研"
description: "archive/ 下三个同类项目的架构拆解、可借鉴点与坑；Sentry 技术选型的输入"
---

调研时间：2026-09-22
参考资料位置：`Sentry/archive/`（只读，不参与构建）

## 一、清单

| 项目 | 定位 | 语言/栈 | 规模 | 许可证 | 参考价值 |
| --- | --- | --- | --- | --- | --- |
| DouyinLiveRecorder | 多平台直播录制（基于 FFmpeg，可循环值守） | Python 3.11 + FFmpeg | 49 文件，小 | MIT (Hmily) | 平台适配层、配置与推送，Quick & Dirty 路线 |
| Dy-Danmu | 抖音直播间弹幕采集（不录视频） | Python + WebSocket + Protobuf | 26 文件，小 | 未声明（本人私有仓库） | 抖音协议一手经验、消息类型清单、踩坑记录 |
| rust-srec | 全自动录播系统（开播即录） | Rust + Axum + SQLite + Tauri/React 前端 | 1551 文件，大 | MIT | 工程架构范本：服务容器、调度、事件、后处理流水线 |

三者覆盖同一领域（直播录制 / 弹幕采集），但成熟度差距极大：前两个是脚本级工具，rust-srec 是产品级系统。

## 二、DouyinLiveRecorder

**是什么**：配置一组直播间 URL，轮询检测开播状态，用 FFmpeg 录制，支持录制完成后的消息推送。

**结构**：`main.py` 主循环 + `src/`（spider 抓流、stream 拉流、room、proxy、http_clients、ab_sign 签名）+ `config/`（INI 配置）+ `msg_push.py`（推送）+ `i18n/`。

**可借鉴**
- 平台适配的组织方式：一个平台一个解析函数，统一返回流地址，新增平台成本低。
- `a_bogus` / `X-Bogus` 签名的纯 Python 实现（`src/ab_sign.py`，SM3+RC4），配合 JS 回退。
- 多语言 i18n、Dockerfile + docker-compose 一键部署。

**局限**
- 单体循环脚本，没有状态机、没有会话概念，中断恢复与故障分类基本靠异常兜底。
- 无后处理流水线、无 Web 管理界面（仅一个静态 index.html）。

## 三、Dy-Danmu

**是什么**：从 DouyinLR 拆出的抖音弹幕专项工具，WebSocket 收 Protobuf 消息，输出 JSONL + HTML。

**结构**：`src/main.py`（CLI 子命令）→ `fetcher.py`（取 WebSocket URL）→ `danmaku.py`（录制核心）→ `monitor.py`（轮询监控）→ `config.py`（INI 中文 key + rooms.json + 热重载）→ `signer.py`/`ab_sign.py`（签名）。

**最有价值的部分：协议一手经验**
- 抖音 WebSocket 共发现 **48 种** 消息类型，已解析 10 种；交接文档里列出了全部方法名与优先级建议。
- 关键坑：礼物消息方法名已从 `WebcastGiftMessage` 改为 `WebcastLightGiftMessage`，且 proto 结构完全不同（field 2 = 数量，field 7.1 = 礼物 ID，**无 user 字段**）→ 发送者昵称无法获取，这是协议限制，不是 bug。
- 礼物名称/价格不在 proto 里，需另调 `/webcast/gift/list/` 拉全量映射（1700+ 条，缓存 24h + 内置 14 种回退表）。
- 风控：轮询间隔建议 ≥60 秒。

**可借鉴**：消息类型清单与解析优先级、签名双实现（V8 执行 JS + 纯 Python）、按主播分目录归档、PyInstaller + Inno Setup 打包发版。

**局限**：单平台、单进程、无并发编排；v1.x 是两分支并行维护（main / gift-map），版本管理有点乱。

## 四、rust-srec（架构范本）

**是什么**：Rust 写的自动录播系统，覆盖 12 个平台（B站/抖音/斗鱼/虎牙/Twitch/TikTok 等），Docker 一行启动，自带 Web 界面与 REST API。

**分层**
- `crates/`：协议与容器（flv、hls、mp4、ts、h264/h265/av1、aac、amf0）、`flv-fix`/`hls-fix` 修复、`mesio` 内置下载引擎、`platforms` 平台提取器。
- `rust-srec/`：后端（Axum REST API + SQLite + migrations）、`frontend/`（Web UI）、`src-tauri/`（桌面壳）。
- 两个独立 CLI：`strev`（解析直播链接取流信息）、`mesio`（命令行下载并修复 FLV/HLS）。

**架构要点**
- 控制面 / 数据面 / 持久化三层分离；`ServiceContainer` 作为组合根统一装配与优雅退出。
- 调度用 **supervisor + actor**：`StreamerActor`（每主播自调度循环）、`PlatformActor`（批量探测）、`Supervisor`（生命周期与崩溃恢复，连续 10 次崩溃后停止重启）。
- `SessionLifecycle` 独占会话状态机，带**滞后窗口（hysteresis）**：下播信号先转 `Ending`，窗口内重新开播则 `Resumed`，避免抖动误停。
- 事件用 Tokio `broadcast`；`MonitorEvent` 走 **DB-backed Outbox**（状态变更与事件写入同一事务），防止"状态变了但事件丢了"。
- `DownloadManager`：并发槽位 + 按引擎/配置隔离的熔断器；引擎抽象为 `ffmpeg` / `streamlink` / 内置 `mesio`。
- `PipelineManager`：DB 队列 + DAG 后处理（分段、视频+弹幕配对、会话完成三种触发），支持重启恢复。
- 输出根写入门（output root gate）：磁盘写满这类 FS 单点故障，用一个 CAS 单飞冷却降级，避免几十个主播同时重试打爆日志。
- 四层配置合并（全局 → 平台 → 模板 → 主播覆盖），热更新广播。
- 工程规范齐全：根 `AGENTS.md` 划分区域并给出命令与验证矩阵，`CONTRIBUTING.md`、文档站（VitePress，中英双语）。

**可借鉴**：上述几乎全部架构决策；尤其是会话状态机 + 滞后窗口、Outbox、熔断器、后处理 DAG。
**成本提示**：这是 1551 文件的产品级工程，照搬会严重超配。Sentry 若只做单平台或轻量场景，应只取骨架子集。

## 五、横向对比

| 维度 | Python 脚本路线（DouyinLiveRecorder / Dy-Danmu） | Rust 系统路线（rust-srec） |
| --- | --- | --- |
| 上手速度 | 快，几百行能跑 | 慢，需要先搭骨架 |
| 长期值守稳定性 | 靠异常兜底，重启恢复弱 | 会话状态机 + Outbox + 熔断，重启可恢复 |
| 平台扩展 | 加个函数即可 | 实现 platform extractor trait |
| 后处理 | 基本没有 | DAG 流水线 |
| 打包分发 | PyInstaller + Inno Setup | Docker + 二进制 + Tauri 桌面 |
| 适合 | 单平台、个人自用、快速验证 | 多平台、7x24、要 Web 管理 |

## 六、给 Sentry 的启示（待与 K先生确认定位后定稿）

1. **先定范围**：只做抖音弹幕 → 沿用 Dy-Danmu 路线（Python，快速）；要"开播即录 + 多平台 + Web 管理" → 必须走 rust-srec 的服务化骨架，语言可仍选 Python（FastAPI + SQLite + APScheduler/asyncio），但要把会话状态机、Outbox、熔断这三件套做进去。
2. **协议资产直接继承**：Dy-Danmu 交接文档里的 48 种消息类型、`WebcastLightGiftMessage` 无 user 字段、礼物映射走 API 这三条是硬经验，Sentry 若碰抖音弹幕应直接复用，别重新逆向。
3. **别重复踩的坑**：轮询间隔 ≥60s；礼物发送者昵称不可得（协议层面，别当 bug 查）；proto 结构会变，需要诊断日志兜底。
4. **许可证**：DouyinLiveRecorder 与 rust-srec 均为 MIT，可参考思路与片段（保留署名）；Dy-Danmu 为本人私有项目，无限制。

## 七、待确认

- Sentry 的目标平台范围（仅抖音？还是多平台？）
- 是否录视频，还是只做弹幕/数据
- 语言与技术栈（Python 快速路线 / Rust 长期路线）
- 交付形态（CLI / Docker+Web / 桌面应用）
