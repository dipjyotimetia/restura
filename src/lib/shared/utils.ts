import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge can't classify custom `text-sp-*` tokens: by default every
 * unknown `text-*` class lands in the text-COLOR group, so a size like
 * `text-sp-12` "conflicts" with a color like `text-sp-muted` and gets dropped
 * (the element then inherits 16px). Declaring the Spatial Depth font-size
 * scale (globals.css `--text-sp-*`) keeps sizes and colors in separate groups.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'sp-9',
            'sp-10',
            'sp-10-5',
            'sp-11',
            'sp-11-5',
            'sp-12',
            'sp-12-5',
            'sp-13',
            'sp-14',
            'sp-16',
            'sp-22',
          ],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${Math.round((bytes / k ** i) * 100) / 100} ${sizes[i]}`;
}

export function formatTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

/** Connection / session uptime as `3h 2m`, `5m 12s`, or `9s`. */
export function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

export function formatDate(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toLocaleString();
}

/**
 * Cut a string to `limit` characters, appending a marker with the count of
 * chars dropped. Shared by every store that bounds a persisted blob's size
 * (console entries, workflow execution history, …) so the "over the limit"
 * marker text stays consistent across the app. `total` is the original length
 * when `str` is already a cut of it.
 */
export function truncateForPersist(str: string, limit: number, total = str.length): string {
  if (str.length <= limit) return str;
  // A slice keeps the whole original in memory; the copy lets a 50 MB body go.
  const kept = structuredClone(str.slice(0, limit));
  return `${kept}…[truncated ${total - limit} chars]`;
}

/**
 * Convert an array of KeyValue items into a plain Record, dropping disabled or
 * blank-key entries. Used by every protocol that builds a header/param map for
 * a network call.
 */
export function keyValuePairsToRecord(
  items: ReadonlyArray<{ key: string; value: string; enabled: boolean }>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const it of items) {
    if (it.enabled && it.key.trim()) out[it.key.trim()] = it.value;
  }
  return out;
}

export function debounce<T extends (...args: never[]) => unknown>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout | null = null;

  return (...args: Parameters<T>) => {
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

export { generateTraceparent } from '@shared/runtime/trace-context';
