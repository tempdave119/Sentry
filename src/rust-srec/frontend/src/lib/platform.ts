/** The platform a streamer or media URL belongs to, or `other`. */
export function getPlatformFromUrl(url: string) {
  return url.toLowerCase().includes('douyin') ? 'douyin' : 'other';
}

/** A platform's display name. */
export function formatPlatformName(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}
