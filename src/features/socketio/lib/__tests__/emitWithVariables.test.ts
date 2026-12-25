import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import type { StreamingVariableScope } from '@/lib/shared/streaming/messageVariables';
import { emitWithVariables, parseEmitArgs, replyAckWithVariables } from '../emitWithVariables';
import { socketioManager } from '../socketioManager';

const scope: StreamingVariableScope = {
  values: { room: 'lobby', token: 'sekrit', n: '7', evt: 'join' },
  secretNames: new Set(['token']),
  handleNames: new Set(),
};

describe('parseEmitArgs', () => {
  it('handles empty, arrays, scalars and invalid JSON', () => {
    expect(parseEmitArgs('  ')).toEqual({ ok: true, args: [] });
    expect(parseEmitArgs('[1,"a"]')).toEqual({ ok: true, args: [1, 'a'] });
    expect(parseEmitArgs('"hi"')).toEqual({ ok: true, args: ['hi'] });
    expect(parseEmitArgs('{oops').ok).toBe(false);
  });
});

describe('emitWithVariables', () => {
  let id: string;
  let emit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    id = useSocketIOStore.getState().createConnection();
    emit = vi.spyOn(socketioManager, 'emit').mockImplementation(() => {});
  });

  afterEach(() => {
    useSocketIOStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });

  const events = () => useSocketIOStore.getState().connections[id]?.events ?? [];

  it('resolves the event name and args before parsing', () => {
    expect(
      emitWithVariables(
        id,
        { eventName: '{{evt}}', args: '[{"room":"{{room}}"},{{n}}]', ack: true },
        scope
      )
    ).toEqual({ ok: true });
    expect(emit).toHaveBeenCalledWith(id, 'join', [{ room: 'lobby' }, 7], true, undefined, {});
  });

  it('says when a whole number goes out rounded', () => {
    emitWithVariables(id, { eventName: 'e', args: '[{"id":9007199254740993}]', ack: false }, scope);
    expect(events().at(-1)).toMatchObject({
      direction: 'system',
      args: [expect.stringContaining('it goes out as 9007199254740992')],
    });
    emitWithVariables(id, { eventName: 'e', args: '["9007199254740993"]', ack: false }, scope);
    expect(events()).toHaveLength(1);
  });

  it('defaults a blank event name to "message"', () => {
    emitWithVariables(id, { eventName: ' ', args: '', ack: false }, scope);
    expect(emit).toHaveBeenCalledWith(id, 'message', [], false, undefined, {});
  });

  it('returns parse errors without emitting', () => {
    const out = emitWithVariables(id, { eventName: 'x', args: '{bad', ack: false }, scope);
    expect(out.ok).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it('warns once about unresolved variables across name and args', () => {
    emitWithVariables(
      id,
      { eventName: '{{who}}', args: '["{{who}}","{{what}}"]', ack: false },
      scope
    );
    expect(events().map((e) => e.args[0])).toEqual([
      'Unresolved variables sent literally: {{who}}, {{what}}',
    ]);
  });

  it('masks secrets in the logged copy', () => {
    emitWithVariables(id, { eventName: 'auth', args: '{"t":"{{token}}"}', ack: false }, scope);
    expect(emit).toHaveBeenCalledWith(
      id,
      'auth',
      [{ t: 'sekrit' }],
      false,
      { eventName: 'auth', args: [{ t: '••••••' }] },
      {}
    );
  });

  it('never echoes a secret in the JSON parse error', () => {
    const out = emitWithVariables(
      id,
      { eventName: 'x', args: '{"t": {{token}} }', ack: false },
      scope
    );
    expect(out.ok).toBe(false);
    expect(out.ok ? '' : out.error).not.toContain('sekrit');
    expect(emit).not.toHaveBeenCalled();
  });

  it('keeps a quote-containing value a single JSON string (no structure injection)', () => {
    const quoty: StreamingVariableScope = {
      ...scope,
      values: { token: 'a"b', room: 'lobby","admin":true,"x":"y' },
      secretNames: new Set(['token']),
    };
    const out = emitWithVariables(
      id,
      { eventName: 'x', args: '[{"room":"{{room}}"},"{{token}}"]', ack: false },
      quoty
    );
    expect(out).toEqual({ ok: true });
    expect(emit).toHaveBeenCalledWith(
      id,
      'x',
      [{ room: 'lobby","admin":true,"x":"y' }, 'a"b'],
      false,
      { eventName: 'x', args: [{ room: 'lobby","admin":true,"x":"y' }, '••••••'] },
      {}
    );
  });

  it('hides args entirely when the masked copy is not valid JSON', () => {
    const numeric: StreamingVariableScope = {
      ...scope,
      values: { pin: '1234' },
      secretNames: new Set(['pin']),
    };
    emitWithVariables(id, { eventName: 'pin', args: '[{{pin}}]', ack: false }, numeric);
    expect(emit).toHaveBeenCalledWith(
      id,
      'pin',
      [1234],
      false,
      { eventName: 'pin', args: ['[args hidden: contains secret values]'] },
      {}
    );
  });

  it('decodes $binary markers to Uint8Array and forwards emit options', () => {
    const out = emitWithVariables(
      id,
      {
        eventName: 'upload',
        args: '[{"file":{"$binary":"AQID"}}]',
        ack: true,
        options: { volatile: true, compress: false, ackTimeoutMs: 2_000 },
      },
      scope
    );
    expect(out).toEqual({ ok: true });
    const [, , wire, , , options] = emit.mock.calls[0] as unknown[];
    const file = (wire as Array<{ file: unknown }>)[0]?.file;
    expect(file).toBeInstanceOf(Uint8Array);
    expect(Array.from(file as Uint8Array)).toEqual([1, 2, 3]);
    expect(options).toEqual({ volatile: true, compress: false, ackTimeoutMs: 2_000 });
  });

  it('rejects invalid base64 in a $binary marker', () => {
    const out = emitWithVariables(
      id,
      { eventName: 'x', args: '{"$binary":"!!notbase64!!"}', ack: false },
      scope
    );
    expect(out.ok).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('emitWithVariables on a desktop connection (#890)', () => {
  const handle = { kind: 'handle' as const, id: 'h-api' };
  const desk: StreamingVariableScope = {
    ...scope,
    handleNames: new Set(['api']),
    secretVariables: { api: handle },
  };
  let id: string;
  let emit: ReturnType<typeof vi.spyOn>;
  let reply: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    id = useSocketIOStore.getState().createConnection();
    emit = vi.spyOn(socketioManager, 'emit').mockImplementation(() => {});
    reply = vi.spyOn(socketioManager, 'replyServerAck').mockImplementation(() => {});
    vi.spyOn(socketioManager, 'resolvesSecretsInMain').mockReturnValue(true);
  });

  afterEach(() => {
    useSocketIOStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });

  it('leaves desktop secret tokens for main and passes their SecretRefs', () => {
    const out = emitWithVariables(
      id,
      {
        eventName: 'auth-{{api}}',
        args: '[{"t":"{{api}}"}]',
        ack: false,
        options: { volatile: true },
      },
      desk
    );
    expect(out).toEqual({ ok: true });
    expect(emit).toHaveBeenCalledWith(id, 'auth-{{api}}', [{ t: '{{api}}' }], false, undefined, {
      volatile: true,
      secretVariables: { api: handle },
    });
    expect(useSocketIOStore.getState().connections[id]?.events).toEqual([]);
  });

  it('refuses a value that smuggles a desktop secret token, in the name or the args', () => {
    const sneaky: StreamingVariableScope = { ...desk, values: { ...desk.values, x: '{{api}}' } };
    const byName = emitWithVariables(id, { eventName: '{{x}}', args: '', ack: false }, sneaky);
    expect(byName.ok ? '' : byName.error).toMatch(/^Not sent: /);
    const byArgs = emitWithVariables(id, { eventName: 'e', args: '["{{x}}"]', ack: false }, sneaky);
    expect(byArgs.ok ? '' : byArgs.error).toMatch(/^Not sent: /);
    const escaped = emitWithVariables(
      id,
      { eventName: 'e', args: '["{{api}}","\\u007b{api}}"]', ack: false },
      desk
    );
    expect(escaped.ok ? '' : escaped.error).toMatch(/^Not sent: /);
    expect(emit).not.toHaveBeenCalled();
  });

  it('hints that a desktop secret token must sit inside a JSON string', () => {
    const out = emitWithVariables(id, { eventName: 'e', args: '[{{api}}]', ack: false }, desk);
    expect(out.ok ? '' : out.error).toContain('must sit inside a JSON string ("{{api}}")');
  });

  it('passes SecretRefs with an ack reply', () => {
    expect(replyAckWithVariables(id, 'srv-1', '["{{api}}"]', desk)).toEqual({ ok: true });
    expect(reply).toHaveBeenCalledWith(id, 'srv-1', ['{{api}}'], undefined, { api: handle });
  });
});

describe('replyAckWithVariables', () => {
  let id: string;
  let reply: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    id = useSocketIOStore.getState().createConnection();
    reply = vi.spyOn(socketioManager, 'replyServerAck').mockImplementation(() => {});
  });

  afterEach(() => {
    useSocketIOStore.getState().removeConnection(id);
    vi.restoreAllMocks();
  });

  it('resolves variables and masks secrets in the logged reply', () => {
    expect(replyAckWithVariables(id, 'srv-1', '[{"t":"{{token}}"},{{n}}]', scope)).toEqual({
      ok: true,
    });
    expect(reply).toHaveBeenCalledWith(id, 'srv-1', [{ t: 'sekrit' }, 7], {
      args: [{ t: '••••••' }, 7],
    });
  });

  it('returns JSON errors without replying', () => {
    expect(replyAckWithVariables(id, 'srv-1', '{bad', scope).ok).toBe(false);
    expect(reply).not.toHaveBeenCalled();
  });
});

describe('socketioManager.emit display override', () => {
  it('logs the display copy while emitting the wire args', () => {
    const id = useSocketIOStore.getState().createConnection();
    const socketEmit = vi.fn();
    const sockets = (socketioManager as unknown as { browserSockets: Map<string, unknown> })
      .browserSockets;
    sockets.set(id, { connected: true, emit: socketEmit });
    try {
      socketioManager.emit(id, 'auth', ['sekrit'], false, { eventName: 'auth', args: ['••••••'] });
      expect(socketEmit).toHaveBeenCalledWith('auth', 'sekrit');
      const sent = useSocketIOStore.getState().connections[id]?.events.at(-1);
      expect(sent?.args).toEqual(['••••••']);
    } finally {
      sockets.delete(id);
      useSocketIOStore.getState().removeConnection(id);
    }
  });
});
