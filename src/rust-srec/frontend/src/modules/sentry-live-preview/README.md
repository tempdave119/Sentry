# sentry-live-preview

Sentry 直播预览的独立前端模块包：**左画面 + 右弹幕布局、可折叠弹幕边栏、实时弹幕面板、合批弹幕 store、WebSocket 桥接、录制/监控操作条**。不依赖 Sentry 主应用代码，可整体复制到其他 React 前端复用。

## 包含内容

| 模块       | 文件                           | 作用                                                                                                                                       |
| ---------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 布局       | `src/LivePreviewLayout.tsx`    | 左视频 + 右弹幕（桌面并排；<768px 上下堆叠）；弹幕可收起为 44px 右侧窄边栏，点击恢复                                                       |
| 弹幕面板   | `src/DanmuPreviewPanel.tsx`    | 实时滚动列表：全部消息类型、礼物名称/数量/抖币、进场默认折叠、延迟对齐 0/2/5/8/15 秒、贴底滚动、回到最新、受控绑定或全部房间选择、收起按钮 |
| 操作条     | `src/PreviewActionBar.tsx`     | 加入监控 / 移出监控 / 开始录制 / 停止录制 + 监控中/录制中状态                                                                              |
| 弹幕 store | `src/store.ts`                 | 100ms 合批提交、每路 2000 条环形缓冲、按绑定 key 隔离、清零/清理 API（零第三方状态库）                                                     |
| WebSocket  | `src/use-live-danmu-socket.ts` | `batch` 帧解析与校验、断线指数退避重连、关闭码处理（4404 过期 / 4422 不支持 / 4429 连接满）                                                |
| 流桥接     | `src/LiveDanmuStream.tsx`      | `LiveDanmuStream` 把 WS 弹幕写入 store；`LiveOverlayFeed` 只把聊天/SC 推给宿主视频弹幕层                                                   |
| 文案       | `src/labels.ts`                | 内置中文/英文标签；支持 `labels` 覆盖任意文案                                                                                              |
| 样式       | `src/live-preview.css`         | 自包含 CSS（`slp-*` 类名 + `--slp-*` 变量，支持 `.dark` 祖先）；不依赖 Tailwind/UI 库                                                      |

## 依赖

- `react` >= 18、`react-dom` >= 18（peer）
- `lucide-react` >= 0.400（peer，仅图标）
- 无状态库、无路由、无请求库、无 Tailwind 依赖；WebSocket 用原生 `WebSocket`。

## 目录

```
sentry-live-preview/
├── package.json
├── README.md
├── src/
│   ├── index.ts                 # 统一导出（并引入 live-preview.css）
│   ├── types.ts                 # LiveDanmuEntry / DanmuEntry / OverlayDanmuItem
│   ├── labels.ts                # 中英文标签与 resolveLabels
│   ├── store.ts                 # 弹幕预览 store + 合批写入
│   ├── use-live-danmu-socket.ts # WS 连接与帧解析
│   ├── LiveDanmuStream.tsx      # WS→store 桥接 + 视频 overlay 喂送
│   ├── LivePreviewLayout.tsx    # 左画面右弹幕布局与折叠边栏
│   ├── DanmuPreviewPanel.tsx    # 弹幕面板
│   ├── PreviewActionBar.tsx     # 监控/录制操作条
│   └── live-preview.css         # 自包含样式
└── __tests__/                   # store / panel / layout / ws 测试
```

## 快速接入

把整个 `sentry-live-preview/` 目录复制到你的前端项目（例如 `src/modules/sentry-live-preview`），然后从它的 `src/index.ts` 导入（也可在 `package.json` 里配置 `sentry-live-preview` 路径别名）。

### 1. 最小组合：布局 + 弹幕面板 + 操作条

```tsx
import {
  DanmuPreviewPanel,
  LIVE_PREVIEW_LABELS_EN,
  LivePreviewLayout,
  PreviewActionBar,
} from '@/modules/sentry-live-preview';

<LivePreviewLayout
  labels={LIVE_PREVIEW_LABELS_EN} // 省略默认中文
  toolbar={
    <PreviewActionBar
      labels={LIVE_PREVIEW_LABELS_EN}
      streamerName={streamer?.name}
      monitored={Boolean(streamer)}
      recording={isRecording}
      busy={isBusy}
      onAddToMonitoring={addToMonitor}
      onRemoveFromMonitoring={removeFromMonitor}
      onStartRecording={startRecording}
      onStopRecording={stopRecording}
    />
  }
  video={<YourPlayer url={streamUrl} />} // 播放器由宿主提供
  danmu={({ hide }) => (
    <DanmuPreviewPanel
      streamerId={previewKey} // 绑定 key：主播 id / 房间 / 播放器 id
      labels={LIVE_PREVIEW_LABELS_EN}
      onHide={hide} // 显示“收起”按钮 → 折叠到右侧边栏
    />
  )}
/>;
```

- `previewKey` 决定弹幕隔离范围：一个播放器/主播一个 key，多路预览互不混流。
- 未提供 `onHide` 时不显示面板收起按钮；收起后 `LivePreviewLayout` 显示带竖排标题的窄边栏，点击即恢复。
- `DanmuPreviewPanel` 也支持不传 `streamerId` 的“全部房间”模式（自带来源下拉）。

### 2. 接入 WebSocket 弹幕流

`LiveDanmuStream` 需要完整 WebSocket URL（含鉴权参数）；拿到后端 `danmu_handle` 后拼出 URL 即可：

```tsx
import { LiveDanmuStream } from '@/modules/sentry-live-preview';

function PreviewDanmuBridge({ handle, token, previewKey, onRenewHandle }) {
  const url = token
    ? buildWsUrl(token, `/parse/danmu/ws?handle=${encodeURIComponent(handle)}`)
    : null;
  return (
    <LiveDanmuStream
      url={url}
      previewKey={previewKey}
      onExpired={onRenewHandle} // 关闭码 4404：重新解析/续期 handle 后更新 url
    />
  );
}
```

- `LiveDanmuStream` 放在播放器层（不要放在“视频弹幕开关”内部），这样隐藏视频内弹幕时预览面板仍持续收流。
- 组件卸载或 `previewKey` 变化时会清理该 key 的 store 数据；卸载不会影响后端录制。

### 3. 视频内弹幕 overlay（可选）

```tsx
import { LiveOverlayFeed } from '@/modules/sentry-live-preview';

<LiveOverlayFeed
  previewKey={previewKey}
  onItems={(items) => myOverlay.push(items)} // 仅 chat / super_chat：{text,color,kind,user}
/>;
```

挂载时不会回放历史积压；只转发热门消息类型（聊天、SC），其余类型（礼物/进场/点赞/统计等）只进入右侧面板。

### 4. 样式与主题

组件会自动引入 `src/live-preview.css`（`slp-root` / `slp-panel` / `slp-action-bar` 上定义 `--slp-*` 变量）。需要品牌化时覆盖变量即可：

```css
.slp-root,
.slp-panel,
.slp-action-bar {
  --slp-primary: #0ea5e9;
  --slp-card: #ffffff;
  --slp-border: rgba(15, 23, 42, 0.12);
}
.dark .slp-root,
.dark .slp-panel,
.dark .slp-action-bar {
  --slp-card: #0f172a;
  --slp-text: #e2e8f0;
}
```

已在 `.dark` 祖先下内置深色主题；也可通过 `className` 追加自己的布局类（例如控制视频高度）。

### 5. 文案与多语言

默认使用中文标签 `LIVE_PREVIEW_LABELS_ZH`，另导出 `LIVE_PREVIEW_LABELS_EN`；任意组件都可传 `labels={{ ...LIVE_PREVIEW_LABELS_ZH, startRecording: '开录' }}` 局部覆盖。

## 后端契约

WebSocket 文本帧（`LiveDanmuStream` / `useLiveDanmuSocket` 解析）：

```json
{
  "type": "batch",
  "items": [
    {
      "type": "chat",
      "user_id": "u1",
      "username": "观众",
      "content": "你好",
      "color": 16777215,
      "timestamp_ms": 1790000000000,
      "gift_name": "",
      "gift_count": 0,
      "gift_price": 0
    }
  ]
}
```

- `type`：`chat` / `gift` / `super_chat` / `like` / `user_join` / `follow` / `subscription` / `stats` / `fans_club` / `room_info` / `system` / `other`；礼物类带 `gift_name` / `gift_count` / `gift_price`。
- 关闭码：`4404` handle 失效（调用 `onExpired` 并停止重试）、`4422` 平台无可用弹幕（停止）、`4429` 连接数满（至少等 15s 再重试）；其他断开按 1s→30s 指数退避重连。
- 预览是旁路观察：连接断开、面板隐藏/收起都不应影响后端录制；后端可在订阅端落后时丢弃旧消息。

## 在 Sentry 主前端中的使用

- 模块位于 `src/rust-srec/frontend/src/modules/sentry-live-preview/`，主应用通过 `@/modules/sentry-live-preview` 导入。
- 鉴权适配层在 `src/rust-srec/frontend/src/components/player/live-danmu-bridge.tsx`：读取会话 token 并拼接 WS URL，再交给包内的 `LiveDanmuStream`。
- 预览页通过 `LivePreviewLayout` + `PreviewActionBar` + `DanmuPreviewPanel` 组合；直播弹幕文本的语言由 `i18n.locale` 选择中/英文标签。

## 验证

在 Sentry 前端目录执行：

```bash
pnpm test src/modules/sentry-live-preview
pnpm typecheck && pnpm lint && pnpm build
```

包内测试覆盖：store 合批/环形缓冲/隔离/清理、面板绑定/进场折叠/礼物展示/收起按钮/延迟过滤、布局折叠与操作条回调、WS 帧解析与 4404/4422/4429 重连策略、overlay 回流。

## 已知边界

- 不包含视频播放器实现（HLS/FLV/MSE、ArtPlayer 等由宿主负责）。
- 不做弹幕落盘/XML 解析，也不做后端弹幕采集；只处理实时预览展示。
- store 为模块级单例；同页多实例请用不同 `previewKey` 隔离，或复制为独立模块实例。
- 依赖 `lucide-react` 图标；不使用 Tailwind 类名，样式全部在 `live-preview.css` 中。
