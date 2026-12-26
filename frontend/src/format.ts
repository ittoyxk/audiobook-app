export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return "";
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const date = new Date(timestamp);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 根据字符串稳定地挑选一组封面配色（同一本书每次打开颜色一致）。 */
const COVER_PALETTES = [
  ["#2f5d50", "#7fb39c", "#f4ead2"],
  ["#7a3b2e", "#d08a63", "#f8e8d4"],
  ["#2c3e66", "#8aa4d6", "#f0eadc"],
  ["#5b3a6b", "#b08cc4", "#f6ead9"],
  ["#8a5a1f", "#dcae62", "#fbf0d8"],
  ["#1f5a63", "#79b7bd", "#eef3e6"],
  ["#6b2f46", "#c9809e", "#fbe9df"],
  ["#3f4a2c", "#9cae72", "#f5efd9"],
];

export function coverPalette(seed: string): { from: string; to: string; ink: string } {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const palette = COVER_PALETTES[hash % COVER_PALETTES.length] ?? COVER_PALETTES[0]!;
  return { from: palette[0]!, to: palette[1]!, ink: palette[2]! };
}

export function initialOf(title: string): string {
  const trimmed = title.trim().replace(/^[《「『【\[(（\s]+/, "");
  const first = Array.from(trimmed)[0] ?? "书";
  return /[a-zA-Z]/.test(first) ? first.toUpperCase() : first;
}
