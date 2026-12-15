/** One live danmu item as relayed by the WebSocket batch frame. */
export interface LiveDanmuEntry {
  /** Stable message type token: chat / gift / super_chat / like / user_join / stats / fans_club / room_info / ... */
  type: string;
  user_id: string;
  username: string;
  content: string;
  /** `0xRRGGBB`, or `null` for the default colour. */
  color: number | null;
  timestamp_ms: number;
  gift_name: string;
  gift_count: number;
  gift_price: number;
}

/** A danmu entry stored for the preview panel. */
export interface DanmuEntry {
  /** Locally assigned incremental id, used as the React key. */
  id: number;
  /** Preview binding key: a streamer id, room key or any host-chosen isolation key. */
  streamerId: string;
  type: string;
  userId: string;
  username: string;
  content: string;
  color: number | null;
  timestampMs: number;
  giftName: string;
  giftCount: number;
  giftPrice: number;
}

export type DanmuEntryInput = Omit<DanmuEntry, 'id'>;

/** What a host's video overlay needs for one chat / super-chat comment. */
export interface OverlayDanmuItem {
  text: string;
  color: number | null;
  kind: 'chat' | 'superchat';
  user: string;
}
