import { describe, expect, it } from 'vitest';
import {
  AUTH_PROTOCOL_SUPPORT,
  authTypeGroups,
  authTypeSupported,
  unsupportedAuthLabels,
} from '../auth-capabilities';
import { GRPC_UNSUPPORTED_AUTH } from '../grpc-request-policy';
import { SIGN_AT_WIRE_AUTH_LABELS } from '../sign-at-wire-auth';
import { websocketUnsupportedAuthError } from '../streaming-auth';
import { buildWsseDigest, buildWsseHeaderSync } from '../wsse-header';

/** The one auth capability table every protocol's picker and refusal read (#894). */
describe('auth capability table', () => {
  it('lets HTTP apply every type and header-only protocols just the header types', () => {
    expect(AUTH_PROTOCOL_SUPPORT.http).toContain('ntlm');
    for (const protocol of ['sse', 'websocket'] as const) {
      expect([...AUTH_PROTOCOL_SUPPORT[protocol]].sort()).toEqual(
        ['api-key', 'basic', 'bearer', 'none', 'oauth2'].sort()
      );
    }
    expect(authTypeSupported('grpc', 'wsse')).toBe(true);
    expect(authTypeSupported('grpc', 'aws-signature')).toBe(true);
    expect(authTypeSupported('sse', 'wsse')).toBe(false);
    expect(authTypeSupported('websocket', undefined)).toBe(true);
  });

  it('derives the gRPC refusal list and the sign-at-wire labels from the table', () => {
    expect(GRPC_UNSUPPORTED_AUTH).toEqual(unsupportedAuthLabels('grpc'));
    expect(Object.keys(GRPC_UNSUPPORTED_AUTH).sort()).toEqual(['digest', 'ntlm', 'oauth1'].sort());
    expect(Object.keys(SIGN_AT_WIRE_AUTH_LABELS).sort()).toEqual(
      ['aws-signature', 'digest', 'ntlm', 'oauth1', 'wsse'].sort()
    );
    expect(unsupportedAuthLabels('http')).toEqual({});
  });

  it('builds picker groups with only the types a protocol applies', () => {
    const ws = authTypeGroups('websocket');
    expect(ws.map((g) => g.label)).toEqual(['Common', 'OAuth']);
    expect(ws.flatMap((g) => g.options.map((o) => o.value))).not.toContain('wsse');
    const grpc = authTypeGroups('grpc');
    expect(grpc.find((g) => g.label === 'Enterprise')?.options.map((o) => o.value)).toEqual([
      'aws-signature',
      'wsse',
    ]);
    expect(authTypeGroups('http').flatMap((g) => g.options)).toHaveLength(10);
  });

  it('refuses sign-at-wire auth for a WebSocket handshake', () => {
    expect(websocketUnsupportedAuthError({ type: 'bearer' })).toBeUndefined();
    expect(websocketUnsupportedAuthError(undefined)).toBeUndefined();
    expect(websocketUnsupportedAuthError({ type: 'ntlm' })).toMatch(
      /^NTLM auth can't be applied to WebSocket connections/
    );
  });
});

describe('buildWsseHeaderSync (#1098)', () => {
  const attr = (header: string, name: string) =>
    new RegExp(`${name}="([^"]*)"`).exec(header)?.[1] ?? '';

  it('matches the async digest for the same nonce and time', async () => {
    const header = buildWsseHeaderSync({ username: 'alice', password: 'secret' });
    const nonce = Uint8Array.from(atob(attr(header, 'Nonce')), (c) => c.charCodeAt(0));
    const expected = await buildWsseDigest(
      { username: 'alice', password: 'secret' },
      { nonce, created: attr(header, 'Created') }
    );
    expect(header).toBe(expected);
  });

  it('uses a fresh nonce per call and supports PasswordText', () => {
    const a = buildWsseHeaderSync({ username: 'u', password: 'p' });
    const b = buildWsseHeaderSync({ username: 'u', password: 'p' });
    expect(attr(a, 'Nonce')).not.toBe(attr(b, 'Nonce'));
    expect(
      buildWsseHeaderSync({ username: 'u', password: 'p', passwordType: 'PasswordText' })
    ).toBe('UsernameToken Username="u", PasswordText="p"');
    expect(() => buildWsseHeaderSync({ username: '', password: 'p' })).toThrow(/username/);
  });
});
