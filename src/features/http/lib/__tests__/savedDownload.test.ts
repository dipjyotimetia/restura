import { describe, expect, it } from 'vitest';
import type { Response } from '@/types';
import { downloadNotice, withoutDownloadPath } from '../savedDownload';

const response = (extra: Partial<Response> = {}): Response => ({
  id: 'x',
  requestId: 'r',
  status: 200,
  statusText: 'OK',
  headers: {},
  body: '',
  size: 2 * 1024 * 1024,
  time: 1,
  timestamp: 1,
  ...extra,
});
const saved = {
  state: 'saved',
  requestId: 'q',
  path: '/home/me/a.zip',
  fileName: 'a.zip',
  pausedMs: 0,
} as const;

describe('withoutDownloadPath', () => {
  it('replaces the file path with a note for history and the console', () => {
    const kept = withoutDownloadPath(response({ download: saved }));
    expect(kept.bodyNotice).toBe('Saved to a file: a.zip (2 MB).');
    expect(JSON.stringify(kept)).not.toContain('/home/me');
    expect(
      withoutDownloadPath(response({ download: saved, bodyNotice: 'Raw bytes.' })).bodyNotice
    ).toBe('Saved to a file: a.zip (2 MB). Raw bytes.');
  });

  it('leaves an ordinary response alone', () => {
    const plain = response();
    expect(withoutDownloadPath(plain)).toBe(plain);
  });
});

describe('downloadNotice', () => {
  it('says that nothing was kept when the dialog was closed', () => {
    const download = { state: 'dismissed', requestId: 'q', pausedMs: 5 } as const;
    expect(downloadNotice(response({ download }))).toBe('Not saved: the save dialog was closed.');
  });
});
