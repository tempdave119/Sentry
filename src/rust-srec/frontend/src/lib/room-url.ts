/**
 * 从直播页 URL 里提取房间号。
 *
 * 用途：把"正在播放的 URL"和"监控列表里的主播"对上是同一间房 —— 这样预览
 * 面板能自动绑定到对应主播，并在预览内直接开录/停录、加入/移出监控。
 * 只认 path 里连续 6 位以上的数字段，因此天然免疫 query 参数、尾斜杠、
 * http/https 差异。抖音直播间 URL 形如 `live.douyin.com/48733413122`。
 */
export function extractRoomId(url: string | null | undefined): string | null {
  if (!url) return null;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = url;
  }
  const match = /(\d{6,})/.exec(pathname);
  return match ? match[1] : null;
}
