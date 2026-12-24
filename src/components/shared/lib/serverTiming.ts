export interface ServerTimingEntry {
  name: string;
  dur?: number;
  desc?: string;
}

/** The `Server-Timing` header's metrics, in order. */
export function parseServerTiming(headers: Record<string, string | string[]>): ServerTimingEntry[] {
  const raw = headers['server-timing'] ?? headers['Server-Timing'];
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: ServerTimingEntry[] = [];
  for (const entry of list) {
    for (const part of entry.split(',')) {
      const segs = part.split(';').map((s) => s.trim());
      const first = segs[0];
      if (!first) continue;
      const parsed: ServerTimingEntry = { name: first };
      for (const seg of segs.slice(1)) {
        const eq = seg.indexOf('=');
        if (eq < 0) continue;
        const k = seg.slice(0, eq).trim().toLowerCase();
        const v = seg
          .slice(eq + 1)
          .trim()
          .replace(/^"|"$/g, '');
        if (k === 'dur') parsed.dur = Number(v);
        else if (k === 'desc') parsed.desc = v;
      }
      out.push(parsed);
    }
  }
  return out;
}
