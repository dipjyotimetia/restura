import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import type { StreamingVariableScope } from '@/lib/shared/streaming/messageVariables';
import type { KeyValue } from '@/types';
import { connectWithVariables } from '../connectWithVariables';
import { socketioManager } from '../socketioManager';

const handle = { kind: 'handle' as const, id: 'h-api' };
const scope: StreamingVariableScope = {
  values: { host: 'example.test', user: 'alice', token: 'sekrit', room: 'lobby' },
  secretNames: new Set(['token']),
  handleNames: new Set(['api']),
  secretVariables: { api: handle },
};

const kv = (key: string, value: string, enabled = true): KeyValue => ({
  id: `${key}-${value}`,
  key,
  value,
  enabled,
});

describe('connectWithVariables', () => {
  let id: string;
  let connect: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    id = useSocketIOStore.getState().createConnection();
    connect = vi.spyOn(socketioManager, 'connect').mockImplementation(() => {});
  });

  afterEach(() => {
    useSocketIOStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });

  const set = (fields: Partial<ReturnType<typeof conn>>) => {
    const store = useSocketIOStore.getState();
    for (const [field, value] of Object.entries(fields)) {
      store.updateConnectionField(id, field as never, value as never);
    }
  };
  const conn = () =>
    useSocketIOStore.getState().connections[id] as NonNullable<
      ReturnType<typeof useSocketIOStore.getState>['connections'][string]
    >;
  const logged = () => conn().events.map((e) => e.args[0]);
  const sent = () => connect.mock.calls[0]?.[1] as Record<string, unknown>;

  it('resolves plain variables in key-value auth keys and values', () => {
    set({
      url: 'https://{{host}}',
      auth: [kv('{{user}}', 'Bearer {{token}}'), kv('off', '{{user}}', false)],
    });
    expect(connectWithVariables(id, scope, false)).toEqual({ ok: true });
    expect(sent()).toMatchObject({ url: 'https://example.test', auth: { alice: 'Bearer sekrit' } });
    expect(sent()).not.toHaveProperty('secretVariables');
    // The template stays in the store; nothing resolved is written back.
    expect(conn().auth[0]).toMatchObject({ key: '{{user}}', value: 'Bearer {{token}}' });
  });

  it('resolves the namespace, path, query and header values', () => {
    set({
      url: 'https://{{host}}',
      namespace: '/{{room}}',
      path: '/io-{{room}}',
      query: [kv('room', '{{room}}')],
      extraHeaders: [kv('X-User', '{{user}}')],
    });
    connectWithVariables(id, scope, false);
    expect(sent()).toMatchObject({
      namespace: '/lobby',
      path: '/io-lobby',
      query: { room: 'lobby' },
      extraHeaders: { 'X-User': 'alice' },
    });
  });

  it('on desktop leaves desktop secret tokens for main and passes their SecretRefs', () => {
    set({
      url: 'https://{{host}}',
      auth: [kv('key', '{{api}}')],
      query: [kv('{{api}}', 'q')],
      extraHeaders: [kv('Authorization', 'Bearer {{api}}')],
    });
    expect(connectWithVariables(id, scope, true)).toEqual({ ok: true });
    expect(sent()).toMatchObject({
      auth: { key: '{{api}}' },
      query: { '{{api}}': 'q' },
      extraHeaders: { Authorization: 'Bearer {{api}}' },
      secretVariables: { api: handle },
    });
    expect(logged()).toEqual([]);
  });

  it('never defers a header name: the token is flagged and sent as written', () => {
    set({ url: 'https://{{host}}', extraHeaders: [kv('{{api}}', 'v')] });
    connectWithVariables(id, scope, true);
    expect(sent()).toMatchObject({ extraHeaders: { '{{api}}': 'v' } });
    expect(sent()).not.toHaveProperty('secretVariables');
    expect(logged()).toEqual(['Unresolved variables sent literally: {{api}}']);
  });

  it('on web keeps desktop secret tokens literal with a warning', () => {
    set({ url: 'https://{{host}}', auth: [kv('key', '{{api}}')] });
    connectWithVariables(id, scope, false);
    expect(sent()).toMatchObject({ auth: { key: '{{api}}' } });
    expect(sent()).not.toHaveProperty('secretVariables');
    expect(logged()).toEqual(['Unresolved variables sent literally: {{api}}']);
  });

  it('says when a whole number in the JSON auth goes out rounded', () => {
    set({ url: 'https://h', authMode: 'json', authJson: '{"id":9007199254740993}' });
    connectWithVariables(id, scope, false);
    expect(logged()).toEqual([expect.stringContaining('9007199254740993 is too large')]);
  });

  it('defers a desktop secret inside a JSON auth string', () => {
    set({ url: 'https://{{host}}', authMode: 'json', authJson: '{"t":"{{api}}","u":"{{user}}"}' });
    expect(connectWithVariables(id, scope, true)).toEqual({ ok: true });
    expect(sent()).toMatchObject({
      auth: { t: '{{api}}', u: 'alice' },
      secretVariables: { api: handle },
    });
  });

  it('hints where a desktop secret must sit when the JSON auth does not parse', () => {
    set({ url: 'https://{{host}}', authMode: 'json', authJson: '{"t": {{api}} }' });
    const out = connectWithVariables(id, scope, true);
    expect(out.ok).toBe(false);
    expect(out.ok ? '' : out.error).toContain('must sit inside a JSON string');
    expect(connect).not.toHaveBeenCalled();
    expect(logged()[0]).toMatch(/^Connection failed: Invalid auth JSON/);
  });

  it('reports the masked parse error when a secret value broke the JSON auth', () => {
    set({ url: 'https://{{host}}', authMode: 'json', authJson: '{"t": {{token}} }' });
    const out = connectWithVariables(id, scope, false);
    expect(out.ok ? '' : out.error).not.toContain('sekrit');
    expect(out.ok ? '' : out.error).not.toContain('desktop secret');
  });

  it('refuses a JSON escape that spells a desktop secret token only once parsed', () => {
    set({
      url: 'https://{{host}}',
      authMode: 'json',
      authJson: '{"a":"{{api}}","b":"\\u007b{api}}"}',
    });
    const out = connectWithVariables(id, scope, true);
    expect(out.ok).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses a plain value that smuggles a desktop secret token', () => {
    const sneaky: StreamingVariableScope = { ...scope, values: { ...scope.values, x: '{{api}}' } };
    set({ url: 'https://{{host}}', auth: [kv('k', '{{x}}')] });
    const out = connectWithVariables(id, sneaky, true);
    expect(out.ok).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it('rejects an unknown connection', () => {
    expect(connectWithVariables('nope', scope, false)).toEqual({
      ok: false,
      error: 'Unknown connection',
    });
  });
});
