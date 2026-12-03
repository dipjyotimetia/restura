import 'fake-indexeddb/auto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db } from '../database';
import {
  __resetStorageEventsForTests,
  isDbClosed,
  STORAGE_DB_CLOSED_EVENT,
} from '../persistence/storageEvents';

describe('ResturaDB versionchange', () => {
  afterAll(() => db.delete());

  it('closes the connection and raises a notice instead of failing writes silently', async () => {
    __resetStorageEventsForTests();
    await db.open();
    const listener = vi.fn();
    window.addEventListener(STORAGE_DB_CLOSED_EVENT, listener);
    (db.on('versionchange') as unknown as { fire: (e: unknown) => void }).fire({});
    window.removeEventListener(STORAGE_DB_CLOSED_EVENT, listener);
    expect(db.isOpen()).toBe(false);
    expect(isDbClosed()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
