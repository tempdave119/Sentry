# Supported Platforms

Sentry supports Douyin only. Additional platform implementations are intentionally removed; the `Platform` trait boundary is retained for future extensions.

## Platform List

| Platform | URL Format | Protocol | Danmaku |
|----------|------------|----------|---------|
| [Douyin](./douyin.md) | `live.douyin.com/{room_id}` | FLV/HLS | Yes |

## Related

- [Douyin guide](./douyin.md)
- [Recording engines](../concepts/engines.md)
- [Danmaku and preview](../guides/danmu.md)
