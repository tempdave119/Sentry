# Sentry 产品化与平台插件化分析

## 1. 结论

当前代码是 rust-srec v0.9.1 的薄增强分支，用户可见层仍是上游产品。Sentry 的改造目标不是继续做“另一个 rust-srec”，而是形成自己的产品核心：

- **Sentry 自有**：产品身份、值守与录制体验、通道模型、直播预览、历史回放、存储清理、通知策略、弹幕分析与导出。
- **复用为底层库**：媒体/FLV/HLS 引擎、FFmpeg 转封装、SQLite/HTTP/任务调度等基础设施，隐藏在 Sentry 接口之后。
- **移除/下线**：桌面壳、非抖音平台、通用工作流/云盘/配方、多余通知渠道、上游品牌、文档站与社区入口等与 Sentry 无关的内容。
- **平台形态**：抖音是 Sentry 的第一个平台插件；核心只依赖 Sentry 平台 SPI。后续平台/热修通过独立插件或 sidecar 补丁接入，不修改核心。

## 2. 能力归属矩阵

### 2.1 Sentry 自有核心

| 模块 | 内容 | 现状 |
| ---- | ---- | ---- |
| 产品身份与视觉 | Sentry 名称、Logo、主题、中文优先、导航与文案 | 几乎全是上游，需要重做 |
| 通道模型 | 监控通道、采集通道、通知通道、存储通道 | 目前是上游通用模型，需要收敛成“通道”语义 |
| 值守台 | 主播开播/录制状态、时段检测、快捷启停、实时预览入口 | 未重做 |
| 直播预览 | 左画面 + 右弹幕实时列表、礼物/进场折叠、延迟对齐、预览内开关录制 | 历史项目有实现，v0.9.1 仅保留球员内嵌简易弹幕 |
| 录制与转封装 | 开播自动录制、会话结束自动 MP4、保留源 FLV 开关 | R3 已具备，默认行为可用 |
| 历史与回放 | MP4 优先播放、弹幕查看/下载、按主播/日期筛选 | R3 已打通 MP4 入 `media_outputs`，页面需重做 |
| 存储治理 | 30 天保留、文件清理、回放保护、释放字节统计 | R3 已完成 |
| 通知策略 | Telegram/邮件、四类默认事件、测试、60 秒去重 | R4 已完成 |
| 弹幕分析 | 原始导出、统计报表、词频关键词、实时看板 | R5 待做 |
| 平台插件 SPI | 平台能力契约、注册表、通道能力描述 | 新设计，Phase 2 落地 |

### 2.2 可复用作底层库（不直接暴露上游概念）

- 媒体处理：`crates/flv`、`crates/hls`、`crates/mp4`、`crates/mesio`、`crates/media-types` 等。
- 录后处理：`srec-processors` 的 remux/thumbnail/metadata 等被 Sentry 内部默认流程使用。
- 基础设施：`srec-sqlite`、`srec-api` 基础路由/认证骨架、`srec-core` 领域类型、ULID/UUID、代理客户端等。
- 前端基础：shadcn UI 组件、TanStack Router/Query、图表/播放器基础能力。
- 保留上游 MIT / Apache-2.0 LICENSE、NOTICE 与版权声明；产品更名不删除法律署名。

### 2.3 需要拆除/下线的 Rust-Srec 内容

| 类别 | 处理 | 原因 |
| ---- | ---- | ---- |
| 品牌 | 前端/后端 Swagger/邮件/Telegram/Web Push 全部替换为 Sentry | 不再出现 Rust-Srec 标识 |
| 桌面壳 | 移除 Tauri 桌面 UI、桌面配置页、桌面更新/托盘/密码入口 | Web 优先，个人服务器场景不需要 |
| 非抖音平台 | 删除 Bigo 通知/残留文案/图标、平台通用配置页中的其他平台项 | 已确认只做抖音 |
| 通用工作流/配方/云盘 | 下线 recipes/workflows/presets 与 rclone/rship/baidupcs/aliyunpan/clouddrive2 入口与预设 | Sentry 不做通用上传编排，内部只保留自动 MP4/清理 |
| 多余通知渠道 | 移除 Discord / Gotify / Webhook / 浏览器推送 / 桌面通知 UI 与后端渠道类型 | 需求只保留 Telegram 与邮件 |
| 模板/代理/引擎杂项 | 评估后隐藏或移除不需要的模板、通用引擎/代理配置入口 | 降低认知负担 |
| 上游品牌入口 | 移除上游 GitHub、社区、赞助、文档站、CLI 介绍链接 | 避免感觉仍是 rust-srec |
| 额外 CLI 二进制 | 从默认构建/发布中移除 `mesio-cli`、`strev-cli`、`danmaku-cli` | Sentry 是服务端 Web 产品，CLI 非首版需求 |
| 通用文档站 | 不作为 Sentry 导航与构建产物 | 文档改为 Sentry 部署/使用说明 |

## 3. “通道 + 工具”模型

Sentry 用用户能理解的两个概念组织功能：

### 3.1 通道（Channel）

- **监控通道**：一个平台直播间 → 开播检测 → 直播状态（平台插件提供）。
- **采集通道**：视频流 + 弹幕流采集，独立于预览。
- **通知通道**：Telegram、邮件；按事件开关订阅。
- **存储通道**：本地输出目录；按 30 天保留策略清理。

### 3.2 工具（Tool）

- 转封装（自动 MP4）、弹幕导出（CSV/JSONL/XML）、统计报表、词频关键词、实时看板。
- 直播预览、历史回放、手动删除、配置备份/恢复、通知测试、健康检查。

UI 与配置不再暴露“extractor / processor / pipeline / recipe / DAG”等上游概念，内部仍可复用这些实现。

## 4. 平台插件化方案

### 4.1 平台 SPI（Sentry 自己定义）

核心 crate 只依赖平台能力契约，不直接依赖抖音实现：

| 能力 | 输入 | 输出 |
| ---- | ---- | ---- |
| 平台描述 | 无 | `platform_id`、显示名、URL 规则、能力集 |
| 房间探测 `probe` | 房间 URL、Cookie/代理上下文 | 是否开播、标题、主播名、封面、房间 ID |
| 媒体解析 `resolve_streams` | 房间 URL、上下文 | 清晰度/线路列表（FLV/HLS URL、格式、headers） |
| 弹幕订阅 `danmaku` | 房间 ID/URL、上下文 | 标准化弹幕事件流（聊天/礼物/SC/点赞/进场/统计） |
| 凭据需求 `credential_spec` | 无 | 是否需要 Cookie、登录方式、刷新策略 |
| 可选热修/覆盖 | 插件配置 | 提取逻辑覆盖或补丁参数 |

标准化弹幕事件是 Sentry 自有数据模型，前端预览、弹幕导出、统计、词频、看板都消费该模型，不再绑定平台原始协议。

### 4.2 插件加载方式（分阶段）

1. **Phase 2：进程内插件（Rust crate + SPI）**
   - 新增 `sentry-platform-api`（SPI 类型与 trait）与 `sentry-plugin-douyin`（抖音提取、弹幕、凭据适配）。
   - 核心注册表自动发现内置插件；抖音是第一个内置插件。
   - `srec-recorder` 与 API 只通过 SPI 工作，不再直接 import `platforms-parser` 工厂。
   - 优点：类型安全、单进程、性能好；新增平台只需要新增插件 crate 并注册。

2. **后续：Sidecar 外部插件（推荐的外部形态）**
   - 插件是可执行文件/脚本（Rust、Go、Python、Node 皆可），通过 JSON-RPC/NDJSON over stdio 或本地 HTTP 与核心通信。
   - 插件目录 + manifest 描述 `platform_id`、URL 匹配、能力和版本；核心按需拉起/重启。
   - 适合热修提取逻辑（补丁）与第三方平台，不需要重新构建 Sentry 主镜像。
   - 不推荐直接动态加载 Rust `.so`（Rust ABI 不稳定）或 WASM（网络/TLS/WebSocket 能力受限）。

### 4.3 迁移边界

- `crates/platforms` 当前混合了提取器、抖音实现、弹幕 provider 与通用解析；Phase 2 拆分为：
  - SPI/契约：新 crate（Sentry 自有）。
  - 抖音插件：提取、弹幕、凭据探测迁移到插件 crate。
  - 通用媒体/解析工具：保留为内部库。
- 数据库迁移 seed 的 `platform_config` 行保留兼容，但 API/UI 只显示/操作已安装插件（当前仅 Douyin）。

## 5. 分阶段 WBS

### Phase 1：品牌与身份（当前开始）

- 1.1 前端品牌资源：Sentry Logo/favicon/title/manifest/登录页/侧边栏/Footer，移除上游链接。
- 1.2 前端文案：zh-CN/en 中全部 Rust-Srec/rust-srec 用户可见文案替换为 Sentry。
- 1.3 后端用户可见品牌：邮件主题/落款、Web Push 文案、OpenAPI 信息、导出文件名、MCP 描述。
- 1.4 隐藏/移除 Web 桌面端配置入口与桌面向导入口。
- 1.5 更新 README 为 Sentry 产品说明；保留 LICENSE/NOTICE。
- 验收：构建/前端测试通过；页面、登录、邮件/Telegram/OpenAPI 不再出现 Rust-Srec 品牌（法律声明除外）。

### Phase 2：功能收口 + 平台插件边界

- 2.1 导航与菜单按“值守台/主播/预览/历史/弹幕分析/通知/设置”收敛。
- 2.2 通知渠道只保留 Telegram / 邮件；订阅事件目录收敛。
- 2.3 下线通用工作流/配方/云盘上传/模板/非抖音 UI；简化“录制与存储”设置。
- 2.4 定义 `sentry-platform-api` SPI，拆分抖音插件并接线；移除核心对 `platforms-parser` 工厂的直接依赖。
- 2.5 清理不需要的 CLI/桌面/文档站/残留平台代码与构建成员。
- 验收：页面只保留 Sentry 必需功能；抖音录制/弹幕/通知回归通过；插件边界可新增测试插件。

### Phase 3：直播预览与核心页重做

- 3.1 移植历史项目实时弹幕总线与弹幕面板（全部消息类型、礼物名称、进场折叠、延迟档位、贴底滚动）。
- 3.2 直播预览页：画面 + 弹幕同屏，主播绑定，预览内开始/停止录制、加入/移出监控，预览与录制解耦。
- 3.3 首页值守台：状态概览、主播卡片、最近录制、存储/通知状态。
- 3.4 主播页/录制历史页/设置页 Sentry 化重做。
- 验收：实时观看与弹幕展示、控制操作、历史 MP4 回放、移动端布局。

### Phase 4：R5 弹幕分析与后续

- 弹幕 CSV/JSONL/XML 导出、统计报表、词频关键词、实时看板。
- 礼物名称映射、外部 sidecar 插件加载、ARM64 镜像、HTTPS/反代与认证加固（R6）。

## 6. 约束与风险

- 保持现有服务器数据库与输出目录兼容，不在 Phase 1 重命名内部 crate/环境变量/数据库文件。
- 保留上游许可证与版权声明；移除的是产品品牌与无关功能，不是法律许可文本。
- 平台拆分需保持录制状态机、弹幕采集和分时段检测回归通过，避免破坏已验收的 R1–R4 能力。
- 历史项目代码只作为实现参考移植，新代码不依赖 `archive/` 目录。

## 7. Phase 2 插件化落地记录（2026-12-15）

- 新增 `sentry-platform-api`：Sentry 自有平台插件契约（`PlatformPlugin`、`PlatformCapabilities`、`PlatformDescriptor`）、进程级 `PlatformRegistry`、`ExtractorFactory` / `ProviderRegistry` 门面、平台/弹幕匹配查询；共享媒体与弹幕值类型暂由该 crate 统一转出，后续可继续下沉。
- 新增 `sentry-plugin-douyin`：抖音提取器（含签名、abogus、请求、流解析、proto）、抖音弹幕协议与 provider、proto 生成校验全部迁入插件 crate；通过 `sentry_plugin_douyin::install()` 在服务启动时注册到 Sentry 注册表。
- `platforms-parser` 不再包含任何平台实现，只保留通用提取框架、媒体/Danmaku 协议、统计与 Streamlink 回退；原 `extractor::platforms::douyin`、内置平台注册表与内置弹幕 provider 已移除。
- 核心 crate（`srec-recorder`、`srec-api`、`rust-srec`）不再直接依赖 `platforms-parser`，统一通过 `sentry-platform-api` 工作；`strev` CLI 同步迁移并在启动时安装抖音插件。
- 测试：抖音插件 50 项（含 proto 校验）、平台 API 契约测试、`srec-recorder` 248 项、`srec-api` 129 项、`rust-srec` 122 项与平台元数据集成测试通过；clippy 与 fmt 通过。

## 8. Phase 2 收口记录（2026-12-15）

- 前端：导航收口为值守台 / 直播预览 / 主播 / 录制历史 / 通知 / 设置；通知页与渠道表单只保留 Telegram / Email；下线工作流、下载、引擎、模板、API Key、桌面入口并重定向；全局设置收敛为录制与存储 / 检测与网络 / 弹幕；平台与主播编辑器移除通用管道编辑器；清理未引用组件与测试。
- 后端：移除 `/api/job/presets`、`/api/pipeline/presets`、`/api/pipeline/recipes`、`/api/pipeline/lint-report` 路由及 MCP 预设查询工具；移除 `/api/tools/{baidupcs,aliyunpan,clouddrive2}` 路由、BaiduPCS/CloudDrive2 启动凭据接线与前端对应 API 模块；`PipelineManager` 不再注册 rclone / rship / baidupcs / aliyunpan / clouddrive2 上传处理器，`/api/pipeline/processors` 只返回 Sentry 后处理处理器；代理引用不再统计 job presets。
- 兼容边界：未修改历史迁移与数据库 schema；旧迁移已写入的预设种子与上传记录表仍保留在数据库中以兼容已有部署，仅停止对外入口与处理器注册。若需物理删除种子行，需另立数据库数据迁移审批。

## 9. Phase 2 收口补充：CLI / 桌面 / 文档站 / 模板 UI（2026-12-15）

- 构建成员：移除 `mesio-cli`、`strev-cli`、`danmaku-cli`、`rust-srec/src-tauri`、`rust-srec/docs` 以及上游 `.github`、`plans`、`scripts`、`examples`、旧 `rust-srec/docker-compose.yml` 与 systemd 单元（备份在 `tmp/trimmed-phase2-20261215/`）；workspace `default-members` 仅保留 `rust-srec`；Dockerfile 去掉 CLI/desktop stub 逻辑；移除不再使用的 `indicatif` workspace 依赖；`domain_boundaries` 移除 desktop 约束测试。
- 模板 UI：删除前端 `config/templates` 路由、`api/templates`、模板 schema/服务端函数/query key，主播编辑器移除模板下拉，主播列表移除模板筛选，批量操作移除指派模板；`OwnerLink` 的模板条目不再链接已下线页面；MCP 移除 `template_*` 工具。后端 `/api/templates` 与 `streamer.template_id` 配置继承保留为内部兼容（既有数据库种子与 e2e 配置继承用例仍依赖），产品 Web 面与 MCP 不再暴露模板管理。
- 文档：`src/README.md`、`src/CONTRIBUTING.md`、`src/AGENTS.md`、`src/crates/AGENTS.md`、`src/rust-srec/AGENTS.md`、前端 `README.md`/`AGENTS.md` 去除 CLI、桌面壳、文档站与上游发布流程引用。
- 验证：前端 `typecheck`、`lint`、生产构建通过，测试 107 文件 / 616 用例通过（改动文件格式检查通过；仓库存在 24 个此前已存在的 oxfmt 差异，未纳入本次改动）；后端 `cargo fmt --all --check`、`cargo check --locked --workspace --lib`、`srec-api` 测试与 `--tests` 编译通过。

## 10. Phase 3 进展：直播预览、值守台与历史收口（2026-12-15）

- 弹幕模型与协议：`DanmuType` 增加 `Like/Stats/FansClub/RoomInfo`；抖音插件补齐全部消息类型解析与礼物元数据（`gift_name/gift_count/price`），`/api/parse/danmu/ws` 下发富弹幕帧；解析按消息类型拆函数保持 1MiB 栈回归通过。
- 直播预览：左画面右弹幕（移动端上下堆叠、沉浸模式）；`DanmuPreviewPanel` 支持全部消息类型、礼物名称、进场折叠、延迟档位 0/2/5/8/15 秒、贴底滚动；主播按房间号自动绑定；`LiveDanmuStream` 独立于视频弹幕开关持有 WS，与录制解耦。
- 预览控制：新增停止录制（按下载/按主播）与按主播立即检查开录接口；预览页提供加入/移出监控、开始/停止录制。
- 核心页：首页重做为值守台（直播中/录制中/今日录制/存储、存储与通知状态、主播卡片、最近录制）；录制历史详情移除 Pipeline Jobs 页签。
- 待补：真机浏览器 + 实况直播间冒烟、长时内存与录制解耦运行验证、移动端目视；设置页/主播页在 Phase 2 收口基础上做后续视觉细化。

## 11. Phase 3.5：去上游化第一轮（2026-12-15）

- 边界确认（用户）：保留系统健康、备份与恢复、外观语言；隐藏/删除许可证、日志、代理、平台配置入口。
- 导航与路由：主导航文案改为 Sentry 语义（Watch Desk / Live Preview / Streamers / Recordings）；设置侧栏仅保留全局、备份恢复、系统健康、外观与语言；删除 config/platforms、engines、templates、proxies、logging、license、api-keys、desktop 与 pipeline/downloads 重定向占位路由，运行 `pnpm build` 重建 routeTree。
- 页面重做：直播预览页改为简洁标题栏与空状态并移除 AmbientBackground/渐变装饰；登录页重写 AuthShell 为纯色卡片与 Sentry 文案；录制详情去掉 Timeline 页签、Pipeline Notes、渐变头部，保留概览/文件与 MP4 回放、弹幕查看；录制历史列表标题改 Recordings；备份页移除云备份，主题页收敛为明暗/跟随系统 + 语言（移除主题预设/导入/调色器）。
- 主播与卡片：主播页移除平台筛选、优先级筛选、异常状态筛选与排序浮层；批量操作移除设置优先级；卡片移除上传指示器与无损切片入口；主播录制字段移除优先级选择。
- 清理：删除孤立的上传/无损切片/时间线/流水备注/云备份/平台卡片/代理面板/主题预设/调色器/许可证组件与测试；重建 Lingui 目录（en/zh-CN 各约 1625 条，移除约 2.5 万行已下线功能文案），补齐 4 条缺失中文。
- 验证：`typecheck`、`lint`（0 warnings）、`build` 通过；前端全量测试 100 文件 / 585 用例通过。
- 待后续：主播编辑器 Advanced 表单、设置全局页视觉、后台 API 表面（pipeline/templates/engines/MCP/Swagger）与剩余上游文案/组件的继续收口；部署后逐页浏览器走查。

## 12. 直播预览独立模块包（2026-12-15）

- 新增可移植前端模块包 `src/rust-srec/frontend/src/modules/sentry-live-preview/`（含 `package.json`、`README.md`、`tsconfig.json`、`src/`、`__tests__/`），打包产物 `dist/sentry-live-preview-0.1.0.zip`（本地构建，`dist/` 不入库）。
- 包内包含：`LivePreviewLayout`（左画面右弹幕、折叠边栏、<768px 上下堆叠）、`DanmuPreviewPanel`（全部消息类型、礼物名称/数量/抖币、进场折叠、延迟 0/2/5/8/15s、贴底滚动、回到最新）、`PreviewActionBar`（加入/移出监控、开始/停止录制）、`store.ts`（零第三方状态库的 100ms 合批 + 每路 2000 环形缓冲）、`use-live-danmu-socket.ts`（原生 WebSocket、batch 帧校验、4404/4422/4429 与退避重连）、`LiveDanmuStream`/`LiveOverlayFeed`、中英文标签与自包含 `live-preview.css`（`--slp-*` 变量，`.dark` 深色适配）。
- 主应用改为从 `@/modules/sentry-live-preview` 使用上述能力：`components/player/live-danmu-bridge.tsx` 仅保留 token 解析与 WS URL 拼接适配；删除应用侧重复的 store/panel/use-live-danmu/overlay 桥文件；直播页文案按 `i18n.locale` 选择中/英文标签。
- 验证：包内测试 19 项（store 5、panel 6、layout/action bar/overlay 4、ws 4）；前端全量 101 文件 / 590 用例通过；typecheck / lint / build 通过；Lingui 目录精简至 1605 条。
- 依赖边界：peer 仅 `react`/`react-dom`/`lucide-react`；无 zustand/Tailwind/路由/请求库依赖；视频播放器与后端弹幕采集/落盘不在包内。

## 13. 功能切片包：分时段检测与通知（2026-12-15）

- `packages/sentry-poll-schedule/`（zip：`dist/sentry-poll-schedule-0.1.0.zip`）：分时段检测完整切片——`poll_schedule.rs`（解析/校验/时段计算）、`schedule.rs`（槽位间隔与边界钳制）、迁移 `20261214140000_add_global_poll_windows.sql`、全局与主播前端字段、`INTEGRATION.md` 精确接线点与后端/前端集成说明。
- `packages/sentry-notifications/`（zip：`dist/sentry-notifications-0.1.0.zip`）：通知完整切片——`srec-notify` crate 全量、API 路由与查询、SQLite 模型/仓库、`notification_bridge.rs`、相关 9 个迁移、前端通知组件/页面/schema/server functions、`backend/WIRING.md` 事件源与接线点说明。
- 两个包为基线 `802c3c0` 的只读快照，主仓库仍是单一事实来源；`packages/README.md` 为索引。
