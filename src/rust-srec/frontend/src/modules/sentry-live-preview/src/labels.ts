export interface LivePreviewLabels {
  liveDanmu: string;
  danmuSource: string;
  allRooms: string;
  danmuDelay: string;
  delayTitle: string;
  delayLive: string;
  showJoins: string;
  hideJoins: string;
  joinsTitle: string;
  hideDanmuSidebar: string;
  showDanmuSidebar: string;
  waitingCatchUp: string;
  waitingDanmu: string;
  backToLatest: string;
  coins: string;
  monitoring: string;
  recording: string;
  startRecording: string;
  stopRecording: string;
  unmonitor: string;
  addToMonitoring: string;
}

export const LIVE_PREVIEW_LABELS_ZH: LivePreviewLabels = {
  liveDanmu: '实时弹幕',
  danmuSource: '弹幕来源',
  allRooms: '全部房间',
  danmuDelay: '画面延迟',
  delayTitle: '把弹幕延后显示，抵消直播画面相对弹幕的滞后',
  delayLive: '实时',
  showJoins: '显示进场',
  hideJoins: '隐藏进场',
  joinsTitle: '进场消息通常占大多数，默认折叠',
  hideDanmuSidebar: '隐藏弹幕边栏',
  showDanmuSidebar: '显示弹幕边栏',
  waitingCatchUp: '等待弹幕追上画面…',
  waitingDanmu: '等待弹幕…（直播间未开播或正在连接）',
  backToLatest: '回到最新',
  coins: '抖币',
  monitoring: '监控中',
  recording: '录制中',
  startRecording: '开始录制',
  stopRecording: '停止录制',
  unmonitor: '移出监控',
  addToMonitoring: '加入监控',
};

export const LIVE_PREVIEW_LABELS_EN: LivePreviewLabels = {
  liveDanmu: 'Live danmu',
  danmuSource: 'Danmu source',
  allRooms: 'All rooms',
  danmuDelay: 'Danmu delay',
  delayTitle: 'Delay danmu to match the video, which usually trails the chat',
  delayLive: 'Live',
  showJoins: 'Show joins',
  hideJoins: 'Hide joins',
  joinsTitle:
    'Joins often make up most messages, so they are folded by default',
  hideDanmuSidebar: 'Hide danmu sidebar',
  showDanmuSidebar: 'Show danmu sidebar',
  waitingCatchUp: 'Waiting for danmu to catch up…',
  waitingDanmu: 'Waiting for danmu… (stream offline or connecting)',
  backToLatest: 'Back to latest',
  coins: 'coins',
  monitoring: 'Monitoring',
  recording: 'Recording',
  startRecording: 'Start recording',
  stopRecording: 'Stop recording',
  unmonitor: 'Unmonitor',
  addToMonitoring: 'Add to monitoring',
};

export function resolveLabels(
  overrides?: Partial<LivePreviewLabels>,
  base: LivePreviewLabels = LIVE_PREVIEW_LABELS_ZH,
): LivePreviewLabels {
  return overrides ? { ...base, ...overrides } : base;
}
