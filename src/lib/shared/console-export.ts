import { httpLikeStatus } from '@/lib/shared/console-format';
import {
  isConsoleCredentialHeader,
  sanitizeConsoleEntry,
  sanitizeConsoleFrame,
} from '@/lib/shared/console-sanitization';
import type { HeaderValues } from '@/lib/shared/http-headers';
import {
  type ConsoleEntry,
  type ConsoleFrame,
  entryToCurl,
  isHttpExportCompatible,
} from '@/store/useConsoleStore';

/**
 * Minimal HAR 1.2 shape. We emit just enough for the standard tools
 * (HAR Viewer, Charles, browser DevTools "Import HAR") to recognise the file
 * and render the per-request panes — request URL/method/headers/body and
 * response status/headers/body, plus timings. Fields like cookies, queryString
 * breakdowns, and content negotiation extras are omitted on purpose.
 */
interface HarHeader {
  name: string;
  value: string;
}

interface HarPostParam {
  name: string;
  value?: string;
  fileName?: string;
}

interface HarLog {
  log: {
    version: '1.2';
    creator: { name: string; version: string };
    entries: HarEntry[];
  };
}

interface HarEntry {
  startedDateTime: string;
  time: number;
  request: {
    method: string;
    url: string;
    httpVersion: string;
    headers: HarHeader[];
    queryString: HarHeader[];
    cookies: [];
    headersSize: -1;
    bodySize: -1;
    postData?: { mimeType: string; text: string; params?: HarPostParam[] };
  };
  response: {
    status: number;
    statusText: string;
    httpVersion: string;
    cookies: [];
    headers: HarHeader[];
    content: { size: number; mimeType: string; text: string };
    redirectURL: '';
    headersSize: -1;
    bodySize: -1;
  };
  cache: Record<string, never>;
  timings: { send: number; wait: number; receive: number };
}

function headersToHar(headers: HeaderValues): HarHeader[] {
  const out: HarHeader[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (isConsoleCredentialHeader(name)) continue;
    if (Array.isArray(value)) {
      for (const v of value) out.push({ name, value: v });
    } else {
      out.push({ name, value });
    }
  }
  return out;
}

function queryStringFromUrl(url: string): HarHeader[] {
  try {
    const u = new URL(url);
    const out: HarHeader[] = [];
    for (const [name, value] of u.searchParams) {
      out.push({ name, value });
    }
    return out;
  } catch {
    return [];
  }
}

function contentTypeFromHeaders(headers: HeaderValues): string {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'content-type') {
      return Array.isArray(value) ? (value[0] ?? '') : value;
    }
  }
  return '';
}

export function entriesToHar(entries: ConsoleEntry[]): HarLog {
  return {
    log: {
      version: '1.2',
      creator: { name: 'Restura', version: '1.0' },
      entries: entries.filter(isHttpExportCompatible).map((rawEntry) => {
        const entry = { ...sanitizeConsoleEntry(rawEntry), id: rawEntry.id };
        const reqContentType = contentTypeFromHeaders(entry.request.headers);
        const har: HarEntry = {
          startedDateTime: new Date(entry.timestamp).toISOString(),
          time: entry.response.time,
          request: {
            method: entry.request.method,
            url: entry.resolvedUrl ?? entry.request.url,
            httpVersion: 'HTTP/1.1',
            headers: headersToHar(entry.request.headers),
            queryString: queryStringFromUrl(entry.resolvedUrl ?? entry.request.url),
            cookies: [],
            headersSize: -1,
            bodySize: -1,
            ...(entry.request.formData !== undefined && {
              postData: {
                mimeType: reqContentType || 'multipart/form-data',
                text: '',
                params: entry.request.formData.map(({ name, value, fileName }) =>
                  fileName === undefined ? { name, value } : { name, fileName }
                ),
              },
            }),
            ...(entry.request.body !== undefined && {
              postData: {
                mimeType: reqContentType || 'text/plain',
                text: entry.request.body,
              },
            }),
          },
          response: {
            // HAR consumers treat status 0 as "no response"; gRPC stores its
            // code in status (OK === 0), so map it onto the HTTP equivalent.
            status: httpLikeStatus(entry.protocol, entry.response.status),
            statusText: entry.response.statusText,
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers: headersToHar(entry.response.headers),
            content: {
              size: entry.response.size,
              mimeType: contentTypeFromHeaders(entry.response.headers) || 'text/plain',
              text: entry.response.body,
            },
            redirectURL: '',
            headersSize: -1,
            bodySize: -1,
          },
          cache: {},
          timings: { send: 0, wait: entry.response.time, receive: 0 },
        };
        return har;
      }),
    },
  };
}

export function entriesToNdjson(entries: ConsoleEntry[], frames: ConsoleFrame[] = []): string {
  const entryLines = entries.map((rawEntry) => {
    const entry = { ...sanitizeConsoleEntry(rawEntry), id: rawEntry.id };
    return JSON.stringify({
      recordType: 'entry',
      id: entry.id,
      timestamp: entry.timestamp,
      protocol: entry.protocol ?? 'http',
      source: entry.source ?? { protocol: entry.protocol ?? 'http' },
      request: entry.request,
      ...(entry.resolvedUrl !== undefined && { resolvedUrl: entry.resolvedUrl }),
      response: entry.response,
      ...(entry.nativeDraft && { nativeDraft: entry.nativeDraft }),
      ...(entry.scriptLogs && { scriptLogs: entry.scriptLogs }),
      ...(entry.tests && { tests: entry.tests }),
      ...(entry.bodyTruncated !== undefined && { bodyTruncated: entry.bodyTruncated }),
      ...(entry.requestSize !== undefined && { requestSize: entry.requestSize }),
      ...(entry.runId !== undefined && { runId: entry.runId }),
      ...(entry.runLabel !== undefined && { runLabel: entry.runLabel }),
      ...(entry.iteration !== undefined && { iteration: entry.iteration }),
    });
  });
  const frameLines = frames.map((rawFrame) => {
    const frame = { ...sanitizeConsoleFrame(rawFrame), id: rawFrame.id };
    return JSON.stringify({ recordType: 'frame', ...frame });
  });
  return [...entryLines, ...frameLines].join('\n');
}

export function entriesToCurlBatch(entries: ConsoleEntry[]): string {
  // Reverse so the file lists oldest first — matches the natural order users
  // expect when re-running a sequence of requests.
  return [...entries].filter(isHttpExportCompatible).reverse().map(entryToCurl).join('\n\n');
}

export interface ConsoleExportFile {
  filename: string;
  mimeType: string;
  contents: string;
  excludedEntries: number;
}

export function buildExportFile(
  format: 'har' | 'ndjson' | 'curl',
  entries: ConsoleEntry[],
  frames: ConsoleFrame[] = []
): ConsoleExportFile {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  if (format === 'har') {
    return {
      filename: `restura-console-${ts}.har`,
      mimeType: 'application/json',
      contents: JSON.stringify(entriesToHar(entries), null, 2),
      excludedEntries: entries.filter((entry) => !isHttpExportCompatible(entry)).length,
    };
  }
  if (format === 'ndjson') {
    return {
      filename: `restura-console-${ts}.ndjson`,
      mimeType: 'application/x-ndjson',
      contents: entriesToNdjson(entries, frames),
      excludedEntries: 0,
    };
  }
  return {
    filename: `restura-console-${ts}.sh`,
    mimeType: 'text/x-shellscript',
    // No `-e`: one request that fails must not keep the others from running.
    contents: `#!/usr/bin/env bash\nset -uo pipefail\n\n${entriesToCurlBatch(entries)}\n`,
    excludedEntries: entries.filter((entry) => !isHttpExportCompatible(entry)).length,
  };
}

/**
 * Trigger a browser download for the given export file. Falls back to a no-op
 * if `document` isn't available (test environment).
 */
export function downloadExportFile(file: ConsoleExportFile): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([file.contents], { type: file.mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke after a tick — some browsers won't honour the download if revoked
  // synchronously while the click is still being processed.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
