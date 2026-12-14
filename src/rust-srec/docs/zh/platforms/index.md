# 支持的平台

Sentry 只支持抖音。其他平台的实现已被移除，但保留 `Platform` trait 边界，便于未来扩展。

## 平台列表

| 平台 | URL 格式 | 协议 | 弹幕 |
|------|----------|------|------|
| [抖音](./douyin.md) | `live.douyin.com/{room_id}` | FLV/HLS | 支持 |

## 相关

- [抖音使用说明](./douyin.md)
- [录制引擎](../concepts/engines.md)
- [弹幕与预览](../guides/danmu.md)
