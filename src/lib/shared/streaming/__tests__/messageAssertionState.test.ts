import { describe, expect, it } from 'vitest';
import {
  coerceAssertionConfig,
  type MessageAssertionResult,
  sanitizeAssertionConfigs,
  withMessageAssertion,
} from '../messageAssertionState';

const passed: MessageAssertionResult = { status: 'passed', tests: [], errors: [] };

describe('coerceAssertionConfig', () => {
  it('keeps only a boolean enabled + string script', () => {
    expect(coerceAssertionConfig({ enabled: true, script: 's', extra: 1 })).toEqual({
      enabled: true,
      script: 's',
    });
    expect(coerceAssertionConfig(undefined)).toBeUndefined();
    expect(coerceAssertionConfig('x')).toBeUndefined();
    expect(coerceAssertionConfig({ enabled: 'yes', script: 's' })).toBeUndefined();
    expect(coerceAssertionConfig({ enabled: false, script: 42 })).toBeUndefined();
  });
});

describe('sanitizeAssertionConfigs', () => {
  it('normalises valid configs and drops malformed ones in place', () => {
    const connections: Record<string, unknown> = {
      ok: { id: 'ok', messageAssertion: { enabled: true, script: 's', junk: 1 } },
      bad: { id: 'bad', messageAssertion: { enabled: 'yes' } },
      none: { id: 'none' },
      broken: null,
    };
    sanitizeAssertionConfigs(connections, 'messageAssertion');
    expect(connections.ok).toEqual({ id: 'ok', messageAssertion: { enabled: true, script: 's' } });
    expect(connections.bad).toEqual({ id: 'bad' });
    expect(connections.none).toEqual({ id: 'none' });
    expect(connections.broken).toBeNull();
  });

  it('ignores a missing or non-object connection map', () => {
    expect(() => sanitizeAssertionConfigs(undefined, 'k')).not.toThrow();
    expect(() => sanitizeAssertionConfigs('x', 'k')).not.toThrow();
  });
});

describe('withMessageAssertion', () => {
  const connections = {
    c: { id: 'c', events: [{ id: 'a' }, { id: 'b' }] },
  };

  it('writes the result onto the matching message without mutating the input', () => {
    const next = withMessageAssertion(connections, 'c', 'events', 'b', passed);
    expect(next?.c?.events[1]).toEqual({ id: 'b', assertion: passed });
    expect(next?.c?.events[0]).toBe(connections.c.events[0]);
    expect(connections.c.events[1]).toEqual({ id: 'b' });
  });

  it('returns null when the connection or the message is gone', () => {
    expect(withMessageAssertion(connections, 'missing', 'events', 'a', passed)).toBeNull();
    expect(withMessageAssertion(connections, 'c', 'events', 'evicted', passed)).toBeNull();
  });
});
