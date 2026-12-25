// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory backing injected through the module's test seam
// (__setSecretStoreForTests). vi.mock('electron-store') can NOT be used here:
// the source loads the store via a lazy bare `require('electron-store')`,
// which vitest's ESM-level mocking does not intercept — the real module would
// load and throw under vitest.
const inMemoryStore = new Map<string, unknown>();
const storeWrites = vi.fn();

const fakeStore = {
  get: (key: string) => inMemoryStore.get(key) as never,
  set: (key: string, value: unknown) => void inMemoryStore.set(key, value as never),
  delete: (key: string) => void inMemoryStore.delete(key),
  clear: () => inMemoryStore.clear(),
  has: (key: string) => inMemoryStore.has(key),
  get store() {
    return Object.fromEntries(inMemoryStore.entries()) as never;
  },
  set store(all: Record<string, never>) {
    storeWrites();
    inMemoryStore.clear();
    for (const [key, value] of Object.entries(all)) inMemoryStore.set(key, value);
  },
};

// Mock encrypted-key so the store doesn't talk to safeStorage at import
// time. The key value is irrelevant — the fake store ignores it.
vi.mock('../security/encrypted-key', () => ({
  getOrCreateEncryptedKey: vi.fn(() => 'test-encryption-key'),
  getKeyStoreStatus: vi.fn(() => ({ mode: 'safeStorage', plaintextStores: [] })),
}));

// Mock electron so the IPC policy-stack tests below can register handlers
// against a fake ipcMain and drive them with synthetic events. (The real
// `electron` package's main export is just the executable path — unusable
// under vitest.)
const mockIpcHandle = vi.hoisted(() => vi.fn());
const mockIpcRemoveHandler = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  ipcMain: { handle: mockIpcHandle, removeHandler: mockIpcRemoveHandler },
}));

import { IPC } from '../../shared/channels';
import {
  __setSecretStoreForTests,
  registerSecretHandleIPC,
  resolveInternalSecretHandle,
  secretRateLimiter,
  storeInternalSecretHandle,
  unregisterSecretHandleIPC,
  unwrapSecretValueMain,
} from '../security/secret-handle-store';

describe('secret-handle-store', () => {
  beforeEach(() => {
    inMemoryStore.clear();
    __setSecretStoreForTests(fakeStore);
  });

  describe('unwrapSecretValueMain (pure-function surface)', () => {
    it('passes plain strings through (legacy auth compatibility)', () => {
      expect(unwrapSecretValueMain('plain')).toBe('plain');
    });

    it('returns the value of an inline SecretRef', () => {
      expect(unwrapSecretValueMain({ kind: 'inline', value: 'inline-val' })).toBe('inline-val');
    });

    it('returns undefined for null / undefined / wrong shape', () => {
      expect(unwrapSecretValueMain(undefined)).toBeUndefined();
      expect(unwrapSecretValueMain(null)).toBeUndefined();
      expect(unwrapSecretValueMain({ kind: 'unknown' })).toBeUndefined();
      expect(unwrapSecretValueMain({ kind: 'handle' })).toBeUndefined(); // missing id
      expect(unwrapSecretValueMain(42)).toBeUndefined();
    });

    it('returns empty string for empty inline value (consistent with renderer unwrap)', () => {
      expect(unwrapSecretValueMain({ kind: 'inline', value: '' })).toBe('');
    });
  });

  describe('IPC surface excludes resolve (defense-in-depth invariant)', () => {
    // The single most important security property of this module: the
    // renderer must never be able to read plaintext back out. Verify the
    // module source does NOT include `secret:resolve` as an IPC registration.
    it('does not register any `secret:resolve*` IPC channel', async () => {
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const source = readFileSync(
        join(__dirname, '..', 'security', 'secret-handle-store.ts'),
        'utf8'
      );
      // Allow mentions in comments (the file explains *why* it's NOT exposed);
      // forbid any IPC registration whose channel name BEGINS with
      // 'secret:resolve' — catches typos and variants like
      // 'secret:resolveV2', 'secret:resolve-internal', etc. Registration goes
      // through handleSecretChannel (which wraps ipcMain.handle), so guard
      // both spellings plus a hypothetical IPC.secret.resolve constant.
      expect(source).not.toMatch(/ipcMain\.(handle|on)\(\s*['"]secret:resolve/i);
      expect(source).not.toMatch(/handleSecretChannel\(\s*['"]secret:resolve/i);
      expect(source).not.toMatch(/IPC\.secret\.resolve/);
    });

    it('does not expose resolveSecretHandle through the preload bridge', async () => {
      const { readFileSync, readdirSync } = await import('node:fs');
      const { join } = await import('node:path');
      const preloadDir = join(__dirname, '..', 'preload');
      const preload = [
        readFileSync(join(__dirname, '..', 'preload.ts'), 'utf8'),
        ...readdirSync(preloadDir)
          .filter((entry) => entry.endsWith('.ts'))
          .map((entry) => readFileSync(join(preloadDir, entry), 'utf8')),
      ].join('\n');
      // The preload should NOT mention resolveSecretHandle. If it does, the
      // renderer can read plaintext, defeating the entire pattern.
      expect(preload).not.toMatch(/resolveSecretHandle/);
      // Same broadened pattern as above.
      expect(preload).not.toMatch(/['"]secret:resolve/i);
    });
  });

  describe('IPC policy stack (rate limit → trusted sender → validation)', () => {
    const trustedEvent = (senderId: number) => ({
      senderFrame: { url: 'file:///app/dist/web/index.html', parent: null },
      sender: { id: senderId },
    });

    type IpcHandler = (event: unknown, payload?: unknown) => Promise<Record<string, unknown>>;

    let handlers: Map<string, IpcHandler>;

    beforeEach(() => {
      mockIpcHandle.mockClear();
      registerSecretHandleIPC();
      handlers = new Map(
        mockIpcHandle.mock.calls.map(([channel, fn]) => [channel as string, fn as IpcHandler])
      );
    });

    it('stores many secrets with one write, and refuses only the invalid ones', async () => {
      const event = trustedEvent(41);
      await handlers.get('secret:store')!(event, { value: 'kept' });
      storeWrites.mockClear();
      const result = (await handlers.get('secret:store-many')!(event, [
        { value: 'one', label: 'first' },
        { value: '' },
        { value: 'two' },
        { value: 'three', scope: 'internal:mcp-oauth' },
      ])) as { ok: boolean; ids: Array<string | null> };
      expect(result.ok).toBe(true);
      const [one, empty, two, scoped] = result.ids;
      expect([empty, scoped]).toEqual([null, null]);
      expect(unwrapSecretValueMain({ kind: 'handle', id: one })).toBe('one');
      expect(unwrapSecretValueMain({ kind: 'handle', id: two })).toBe('two');
      expect(storeWrites).toHaveBeenCalledTimes(1);
      expect(inMemoryStore.size).toBe(3);
    });

    it('registers all five channels and no others', () => {
      expect([...handlers.keys()].sort()).toEqual(Object.values(IPC.secret).sort());
    });

    it('tears down exactly the canonical secret channels', () => {
      mockIpcRemoveHandler.mockClear();

      unregisterSecretHandleIPC();

      expect(mockIpcRemoveHandler.mock.calls.map(([channel]) => channel).sort()).toEqual(
        Object.values(IPC.secret).sort()
      );
    });

    it('store → describe → list → delete round-trip preserves the renderer contract', async () => {
      const event = trustedEvent(101);
      const stored = await handlers.get('secret:store')!(event, {
        value: 'hunter2',
        label: 'test-label',
      });
      expect(stored).toEqual({ ok: true, id: expect.any(String) });

      const described = await handlers.get('secret:describe')!(event, { id: stored.id });
      expect(described).toEqual({
        ok: true,
        handle: { label: 'test-label', createdAt: expect.any(Number) },
      });
      // Plaintext never appears in describe/list output.
      expect(JSON.stringify(described)).not.toContain('hunter2');

      const listed = await handlers.get('secret:list')!(event); // zero-arg invoke
      expect(listed).toEqual({
        ok: true,
        handles: [{ id: stored.id, label: 'test-label', createdAt: expect.any(Number) }],
      });

      expect(await handlers.get('secret:delete')!(event, { id: stored.id })).toEqual({ ok: true });
      expect(await handlers.get('secret:list')!(event)).toEqual({ ok: true, handles: [] });
    });

    it('refuses renderer writes over main-owned internal records (#856)', async () => {
      const event = trustedEvent(107);
      const id = '6f1e2d3c-4b5a-8697-a8b9-0c1d2e3f4a5b';
      storeInternalSecretHandle({ id, value: 'oauth-token-blob', scope: 'internal:mcp-oauth' });

      expect(await handlers.get('secret:store')!(event, { id, value: 'attacker' })).toEqual({
        ok: false,
        error: expect.stringMatching(/managed by Restura/),
      });
      expect(
        await handlers.get('secret:store')!(event, { value: 'x', scope: 'internal:mcp-oauth' })
      ).toMatchObject({ ok: false });
      // Not resolvable through the renderer-supplied handle path …
      expect(unwrapSecretValueMain({ kind: 'handle', id })).toBeUndefined();
      expect(resolveInternalSecretHandle(id, 'internal:mcp-oauth')).toBe('oauth-token-blob');
      // … metadata-only in list, and not renderer-deletable (the owning
      // feature removes it: MCP sign-out, turning bucket sync off).
      expect(JSON.stringify(await handlers.get('secret:list')!(event))).not.toContain(
        'oauth-token-blob'
      );
      expect(await handlers.get('secret:delete')!(event, { id })).toEqual({
        ok: false,
        error: expect.stringMatching(/managed by Restura/),
      });
      expect(resolveInternalSecretHandle(id, 'internal:mcp-oauth')).toBe('oauth-token-blob');
    });

    it('copies a handle in main without returning plaintext, and never from/to internal records', async () => {
      const event = trustedEvent(108);
      const stored = await handlers.get('secret:store')!(event, {
        value: 'broker-pw',
        label: 'MQTT',
      });
      const to = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
      const copied = await handlers.get('secret:copy')!(event, { from: stored.id, to });
      expect(copied).toEqual({ ok: true, copied: true });
      expect(JSON.stringify(copied)).not.toContain('broker-pw');
      expect(unwrapSecretValueMain({ kind: 'handle', id: to })).toBe('broker-pw');

      const missing = '1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
      expect(await handlers.get('secret:copy')!(event, { from: missing, to })).toEqual({
        ok: true,
        copied: false,
      });

      const internal = '2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
      storeInternalSecretHandle({ id: internal, value: 'oauth', scope: 'internal:mcp-oauth' });
      // An internal record can be neither the source …
      expect(await handlers.get('secret:copy')!(event, { from: internal, to })).toEqual({
        ok: true,
        copied: false,
      });
      expect(unwrapSecretValueMain({ kind: 'handle', id: to })).toBe('broker-pw');
      // … nor the target.
      expect(
        await handlers.get('secret:copy')!(event, { from: stored.id, to: internal })
      ).toMatchObject({ ok: false, error: expect.stringMatching(/managed by Restura/) });
      expect(resolveInternalSecretHandle(internal, 'internal:mcp-oauth')).toBe('oauth');
    });

    it('clears every handle without exposing plaintext', async () => {
      const event = trustedEvent(106);
      await handlers.get('secret:store')!(event, { value: 'one' });
      await handlers.get('secret:store')!(event, { value: 'two' });

      expect(await handlers.get('secret:clear')!(event)).toEqual({ ok: true });
      expect(await handlers.get('secret:list')!(event)).toEqual({ ok: true, handles: [] });
    });

    it('returns { ok: false, error } on invalid payload instead of rejecting', async () => {
      const event = trustedEvent(102);
      const result = await handlers.get('secret:store')!(event, { value: '' }); // min(1) violation
      expect(result.ok).toBe(false);
      expect(result.error).toEqual(expect.any(String));

      const badId = await handlers.get('secret:delete')!(event, { id: 'not-a-uuid' });
      expect(badId.ok).toBe(false);
    });

    it('rejects labels with control, bidi or separator characters (shown in consent dialogs)', async () => {
      const event = trustedEvent(103);
      for (const label of ['prod\u202Ekey', 'a\u2028b', 'x\u200By', 'tab\there']) {
        const result = await handlers.get('secret:store')!(event, { value: 'v', label });
        expect(result.ok).toBe(false);
      }
      const ok = await handlers.get('secret:store')!(event, { value: 'v', label: 'Prod key ✓' });
      expect(ok.ok).toBe(true);
    });

    it('rejects an untrusted sender frame', async () => {
      const event = {
        senderFrame: { url: 'https://attacker.example/', parent: null },
        sender: { id: 103 },
      };
      await expect(handlers.get('secret:store')!(event, { value: 'x' })).rejects.toThrow(
        /untrusted frame/
      );
    });

    it('rejects a trusted URL loaded in a subframe', async () => {
      const event = {
        senderFrame: { url: 'file:///app/dist/web/index.html', parent: {} },
        sender: { id: 104 },
      };
      await expect(handlers.get('secret:list')!(event)).rejects.toThrow(/untrusted frame/);
    });

    it('enforces the keyed rate limit per webContents', async () => {
      const senderId = 105;
      try {
        const event = trustedEvent(senderId);
        // Exhaust the 600/min budget directly on the limiter, then verify the
        // next IPC call through the handler is rejected.
        while (secretRateLimiter.check(senderId)) {
          /* drain */
        }
        await expect(handlers.get('secret:list')!(event)).rejects.toThrow(/Rate limit exceeded/);
        // A different webContents still has its own budget.
        expect(await handlers.get('secret:list')!(trustedEvent(106))).toEqual({
          ok: true,
          handles: [],
        });
      } finally {
        secretRateLimiter.dispose(senderId);
      }
    });
  });
});
