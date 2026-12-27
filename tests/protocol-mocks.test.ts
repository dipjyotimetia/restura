// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext } from 'node:tls';
import { signSigV4 } from '@shared/protocol/auth-signer';
import {
  buildDigestAuthorization,
  requestTargetOf,
  selectDigestChallenge,
} from '@shared/protocol/digest-auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { TEST_AUTH_FIXTURES } from '../e2e/mocks/authRoutes';
import { certIsCurrent } from '../e2e/mocks/cert';
import { type MockHttpServerHandle, startMockHttpServer } from '../e2e/mocks/httpServer';
import { startMockMcpServer } from '../e2e/mocks/mcpServer';
import { startMockWsServer } from '../e2e/mocks/wsServer';
import { basicAuthHeader } from '../e2e/utils/serverHelpers';
import { ensureCerts } from '../echo-local/certs';

let http: MockHttpServerHandle;
beforeAll(async () => {
  http = await startMockHttpServer();
});
afterAll(() => http.close());

describe('HTTP mock', () => {
  const graphql = (accept: string, body: unknown) =>
    fetch(`${http.url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept },
      body: JSON.stringify(body),
    });

  it('answers a partial GraphQL result with 294, or 200 for a JSON-only client', async () => {
    const partial = { query: '{ hello boom }' };
    const modern = await graphql('application/graphql-response+json', partial);
    expect(modern.status).toBe(294);
    expect(await modern.json()).toMatchObject({
      data: { hello: 'Hello, world!', boom: null },
      errors: [{ message: 'kaboom', path: ['boom'], extensions: { code: 'BOOM_HAPPENED' } }],
    });
    expect((await graphql('application/json', partial)).status).toBe(200);
  });

  it('refuses a GraphQL mutation over GET and malformed variables', async () => {
    const get = (params: Record<string, string>) =>
      fetch(`${http.url}/graphql?${new URLSearchParams(params)}`);
    expect((await get({ query: 'mutation { createUser(name: "x") { id } }' })).status).toBe(405);
    expect((await get({ query: '{ hello }', variables: '{nope' })).status).toBe(400);
  });

  it('counts the bytes of a binary upload', async () => {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([0, 255, 13, 10, 254, 128])]), 'a.bin');
    const res = await fetch(`${http.url}/upload`, { method: 'POST', body: form });
    expect(await res.json()).toMatchObject({
      fields: [{ name: 'file', filename: 'a.bin', size: 6 }],
    });
    const broken = await fetch(`${http.url}/upload`, {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: 'no boundary here',
    });
    expect(broken.status).toBe(400);
  });

  it('lets a page send Authorization', async () => {
    const res = await fetch(`${http.url}/bearer`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(res.headers.get('access-control-allow-headers')).toBe('authorization');
  });
});

describe('sign-in mocks', () => {
  const { client, aws } = TEST_AUTH_FIXTURES;

  it('signs tokens with the key in the JWKS document and names itself as the issuer', async () => {
    const discovery = (await (
      await fetch(`${http.url}/.well-known/openid-configuration`)
    ).json()) as { issuer: string; jwks_uri: string; token_endpoint: string };
    const token = (await (
      await fetch(discovery.token_endpoint, {
        method: 'POST',
        headers: { authorization: basicAuthHeader(client.id, client.secret) },
        body: new URLSearchParams({ grant_type: 'client_credentials' }),
      })
    ).json()) as { access_token: string };
    const { keys } = (await (await fetch(discovery.jwks_uri)).json()) as {
      keys: Array<JsonWebKey>;
    };
    const [head = '', claims = '', signature = ''] = token.access_token.split('.');
    const key = createPublicKey({ key: keys[0] as JsonWebKey, format: 'jwk' });
    expect(
      verify('sha256', Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, 'base64url'))
    ).toBe(true);
    expect(keys[0]).not.toHaveProperty('d');
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      iss: discovery.issuer,
    });
    expect(discovery.issuer).toBe(http.url);
  });

  it.each(['MD5', 'SHA-256'])("accepts the app's %s Digest answer", async (algorithm) => {
    const url = `${http.url}/digest-auth/alice/secret/${algorithm}`;
    const refused = await fetch(url);
    const challenge = selectDigestChallenge([refused.headers.get('www-authenticate') ?? '']);
    if (!challenge) throw new Error('no Digest challenge');
    expect(challenge.algorithm).toBe(algorithm);
    const answer = (password: string) =>
      buildDigestAuthorization(
        challenge,
        { username: 'alice', password },
        { method: 'GET', uri: requestTargetOf(url) }
      );
    const send = async (password: string) =>
      (await fetch(url, { headers: { authorization: await answer(password) } })).status;
    expect(await send('secret')).toBe(200);
    expect(await send('wrong')).toBe(401);
  });

  it('verifies a SigV4 query that holds characters encodeURIComponent leaves alone', async () => {
    const url = `${http.url}/aws/protected?prefix=${encodeURIComponent("a!'()* b")}`;
    const headers = await signSigV4({ method: 'GET', url, headers: {}, body: undefined }, aws);
    expect((await fetch(url, { headers })).status).toBe(200);
  });
});

describe('MCP mock', () => {
  it('refuses a page from another computer, and challenges with the scope to ask for', async () => {
    const mcp = await startMockMcpServer({
      oauth: {
        isAuthorized: () => false,
        authorizationServers: [http.url],
        scopesSupported: ['mcp:tools'],
      },
    });
    try {
      const post = (headers: Record<string, string>) =>
        fetch(mcp.url, { method: 'POST', headers, body: '{}' });
      expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
      const first = await post({ origin: 'http://localhost:5173' });
      expect(first.status).toBe(401);
      expect(first.headers.get('www-authenticate')).toContain('scope="mcp:tools"');
      expect(first.headers.get('www-authenticate')).not.toContain('error=');
      const rejected = await post({ authorization: 'Bearer old' });
      expect(rejected.headers.get('www-authenticate')).toContain('error="invalid_token"');
    } finally {
      await mcp.close();
    }
  });
});

describe('WebSocket mock', () => {
  it.each([
    ['4001', 4001],
    ['1005', 1000],
    ['2500', 1000],
    ['nope', 1000],
    [`4001&reason=${'é'.repeat(100)}`, 4001],
  ])('/close?code=%s closes with %i', async (asked, code) => {
    const server = await startMockWsServer();
    try {
      const socket = new WebSocket(`${server.url}/close?code=${asked}`);
      expect(await new Promise((resolve) => socket.once('close', resolve))).toBe(code);
    } finally {
      await server.close();
    }
  });
});

describe('local certificates', () => {
  it('makes a client bundle that Node opens and replaces one that it cannot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'restura-certs-'));
    try {
      const first = ensureCerts({ dir });
      const open = (path: string) =>
        createSecureContext({ pfx: readFileSync(path), passphrase: first.clientPfxPassphrase });
      expect(() => open(first.clientPfxPath)).not.toThrow();
      expect(ensureCerts({ dir }).serverCert).toEqual(first.serverCert);

      writeFileSync(first.clientPfxPath, 'not a bundle');
      const second = ensureCerts({ dir });
      expect(() => open(second.clientPfxPath)).not.toThrow();
      expect(second.serverCert).not.toEqual(first.serverCert);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts a certificate that ends within the hour as expired', () => {
    const dir = mkdtempSync(join(tmpdir(), 'restura-cert-'));
    const path = join(dir, 'cert.pem');
    try {
      expect(certIsCurrent(path)).toBe(false);
      execFileSync(
        'openssl',
        [
          ...['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-subj', '/CN=x', '-days', '1'],
          ...['-keyout', join(dir, 'key.pem'), '-out', path],
        ],
        { stdio: 'pipe' }
      );
      expect(certIsCurrent(path)).toBe(true);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 23.5 * 3_600_000 });
      expect(certIsCurrent(path)).toBe(false);
    } finally {
      vi.useRealTimers();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
