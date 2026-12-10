import 'fake-indexeddb/auto';
import { consoleSink, type LogRecord, setLogSink } from '@shared/runtime/logger';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  loadBindingInfos,
  loadBlankedNotices,
  loadSyncBase,
  saveBindingInfo,
  saveBlankedNotice,
  saveSyncBase,
} from '../syncBaseDb';

/** Writes rows past the module's own API, as a corrupted or older store would hold them. */
async function rawPut(table: 'bases' | 'bindings' | 'notices', row: unknown): Promise<void> {
  const raw = new Dexie('restura-sync-bases');
  raw
    .version(2)
    .stores({ bases: 'collectionId', bindings: 'collectionId', notices: 'collectionId' });
  await raw.table(table).put(row);
  raw.close();
}

const SENTINEL = 'SENTINEL-VALUE-123';
const logs: LogRecord[] = [];

beforeEach(() => {
  logs.length = 0;
  setLogSink((record) => void logs.push(record));
});
afterEach(() => setLogSink(consoleSink));

const binding = {
  collectionId: 'good',
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'team-bucket',
  prefix: 'p',
  addressing: 'virtual' as const,
  accessKeyId: 'AKID',
  encrypt: true,
};

describe('restura-sync-bases rows are validated on read (ADR 0047)', () => {
  it('an invalid base reads as no base (a 2-way merge), logged without values', async () => {
    await saveSyncBase('ok', { 'a.yaml': { sha256: 'x', content: 'y' } });
    expect((await loadSyncBase('ok'))?.base).toEqual({ 'a.yaml': { sha256: 'x', content: 'y' } });
    await rawPut('bases', {
      collectionId: 'bad',
      base: { 'a.yaml': { sha256: 5, content: SENTINEL } },
      updatedAt: 'now',
    });
    expect(await loadSyncBase('bad')).toBeUndefined();
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(SENTINEL);
  });

  it('skips an invalid binding row and keeps the valid ones', async () => {
    await saveBindingInfo(binding);
    await rawPut('bindings', { ...binding, collectionId: 'broken', addressing: SENTINEL });
    await rawPut('bindings', { collectionId: 'half' });
    expect((await loadBindingInfos()).map((b) => b.collectionId)).toEqual(['good']);
    expect(JSON.stringify(logs)).not.toContain(SENTINEL);
  });

  it('skips an invalid notice row', async () => {
    await saveBlankedNotice('n1', [
      { itemId: 'r1', kind: 'item', label: 'Ping', fields: ['auth.basic.password'] },
    ]);
    await rawPut('notices', { collectionId: 'n2', entries: [{ itemId: 3, label: SENTINEL }] });
    expect(Object.keys(await loadBlankedNotices())).toEqual(['n1']);
    expect(JSON.stringify(logs)).not.toContain(SENTINEL);
  });
});
