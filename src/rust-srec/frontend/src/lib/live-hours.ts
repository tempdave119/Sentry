export function formatLiveDuration(
  secs: number | null | undefined,
  locale: string,
): string {
  if (secs === null || secs === undefined || !Number.isFinite(secs)) return '—';
  const total = Math.max(0, Math.floor(secs));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const nf = new Intl.NumberFormat(locale);
  if (hours > 0) return `${nf.format(hours)}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
