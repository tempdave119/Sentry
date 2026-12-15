# Sentry 功能切片包

面向复用/交接的独立功能切片快照（源码 + 迁移 + 前端入口 + 集成说明 + 测试说明），与 Sentry 主仓库当前代码（基线 `802c3c0`）一致；不会改变主工程运行路径。

| 包 | 内容 | 本地 zip |
| --- | --- | --- |
| [`sentry-poll-schedule`](./sentry-poll-schedule/README.md) | 分时段开播检测（`poll_windows`）：算法、调度边界钳制、全局/主播配置、API 校验、前端字段 | `dist/sentry-poll-schedule-0.1.0.zip` |
| [`sentry-notifications`](./sentry-notifications/README.md) | 通知系统：`srec-notify` crate（Telegram/Email 渠道、事件渲染/本地化、去重、outbox、重试/死信）、API 路由、数据库模型/迁移、事件桥接、前端通知页 | `dist/sentry-notifications-0.1.0.zip` |

说明：
- 包内代码是按原始仓库相对路径或清晰归类复制的快照，便于直接对照/移植；主仓库中的源文件仍是单一事实来源。
- 音频/视频/弹幕等上游复用库不包含在内，仅包含这两个功能自身相关代码与文档。
