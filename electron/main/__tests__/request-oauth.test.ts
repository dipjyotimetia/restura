// @vitest-environment node
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  openExternal: vi.fn(async (_url: string) => undefined),
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/request-oauth-test', isPackaged: false },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (channel: string, fn: unknown) => h.handlers.set(channel, fn) },
  shell: { openExternal: h.openExternal },
}));

import { registerRequestOAuthIPC, signInWithBrowser } from '../security/request-oauth';

const input = {
  authorizationUrl: 'https://idp.example.test/authorize?client_id=c&code_challenge=x',
  tokenUrl: 'https://token.example.test/token',
  state: 'state-0123456789abcdef',
};

/** A browser that signs in at once: calls the redirect with `params` and the state it was given. */
function browser(params: [string, string][] = [['code', 'the-code']]) {
  const opened: URL[] = [];
  const openBrowser = async (raw: string) => {
    const url = new URL(raw);
    opened.push(url);
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
    for (const [key, value] of params) redirect.searchParams.append(key, value);
    await (await fetch(redirect)).text();
  };
  return { opened, openBrowser };
}

const never = new AbortController().signal;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('signInWithBrowser', () => {
  it('returns the code and the address it was issued for, on a free local port', async () => {
    const { opened, openBrowser } = browser();
    const result = await signInWithBrowser(input, { signal: never, openBrowser });
    expect(result.code).toBe('the-code');
    expect(result.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
    expect(opened[0]?.searchParams.get('redirect_uri')).toBe(result.redirectUri);
    expect(opened[0]?.searchParams.get('code_challenge')).toBe('x');
  });

  it('listens on the port and path the user registered', async () => {
    const redirectUri = `http://127.0.0.1:${await freePort()}/my/callback`;
    const result = await signInWithBrowser(
      { ...input, redirectUri: ` ${redirectUri} ` },
      { signal: never, openBrowser: browser().openBrowser }
    );
    expect(result).toEqual({ code: 'the-code', redirectUri });
  });

  it.each([
    'https://app.example.test/callback',
    'http://localhost:8080/callback',
    'http://127.0.0.1/callback',
  ])('refuses a redirect to %s before opening the browser', async (redirectUri) => {
    const openBrowser = vi.fn(async () => undefined);
    await expect(
      signInWithBrowser({ ...input, redirectUri }, { signal: never, openBrowser })
    ).rejects.toThrow('http://127.0.0.1:8080/callback');
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('says which port is taken', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await expect(
      signInWithBrowser(
        { ...input, redirectUri: `http://127.0.0.1:${port}/cb` },
        { signal: never, openBrowser: async () => undefined }
      )
    ).rejects.toThrow(`Port ${port} of the redirect URI is in use`);
    server.close();
  });

  it.each(['http://idp.example.test/authorize', 'file:///etc/passwd', 'javascript:alert(1)'])(
    'never opens %s',
    async (authorizationUrl) => {
      const openBrowser = vi.fn(async () => undefined);
      await expect(
        signInWithBrowser({ ...input, authorizationUrl }, { signal: never, openBrowser })
      ).rejects.toThrow();
      expect(openBrowser).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['the authorization server', 'https://idp.example.test/tenant'],
    ['the token server', 'https://token.example.test'],
  ])('accepts a response that names %s as its issuer', async (_name, iss) => {
    const { openBrowser } = browser([
      ['code', 'the-code'],
      ['iss', iss],
    ]);
    await expect(signInWithBrowser(input, { signal: never, openBrowser })).resolves.toMatchObject({
      code: 'the-code',
    });
  });

  it.each([
    ['another server', ['https://other.example.test']],
    ['two servers', ['https://idp.example.test', 'https://other.example.test']],
    ['no real address', ['idp']],
  ])('refuses a code from %s', async (_name, issuers) => {
    const { openBrowser } = browser([
      ['code', 'the-code'],
      ...issuers.map((iss): [string, string] => ['iss', iss]),
    ]);
    await expect(signInWithBrowser(input, { signal: never, openBrowser })).rejects.toThrow(
      'different server'
    );
  });

  it('reports a refused sign-in', async () => {
    const { openBrowser } = browser([['error', 'access_denied']]);
    await expect(signInWithBrowser(input, { signal: never, openBrowser })).rejects.toThrow(
      'access_denied'
    );
  });

  it('frees the port when the user cancels or the browser does not open', async () => {
    const redirectUri = `http://127.0.0.1:${await freePort()}/cb`;
    const controller = new AbortController();
    const waiting = signInWithBrowser(
      { ...input, redirectUri },
      { signal: controller.signal, openBrowser: async () => controller.abort() }
    );
    await expect(waiting).rejects.toThrow('cancelled');
    const failed = signInWithBrowser(
      { ...input, redirectUri },
      { signal: never, openBrowser: () => Promise.reject(new Error('no browser')) }
    );
    await expect(failed).rejects.toThrow('no browser');
    await new Promise((resolve) => setImmediate(resolve));
    await expect(
      signInWithBrowser(
        { ...input, redirectUri },
        { signal: never, openBrowser: browser().openBrowser }
      )
    ).resolves.toMatchObject({ redirectUri });
  });
});

describe('request OAuth IPC', () => {
  const senderOf = (id: number, url = 'http://localhost:5173/') => {
    const frame = { url };
    return {
      sender: { id, once: vi.fn(), removeListener: vi.fn(), mainFrame: frame, getURL: () => url },
      senderFrame: frame,
    } as unknown as IpcMainInvokeEvent;
  };
  const call = (channel: string) => h.handlers.get(channel) as Handler;

  beforeEach(async () => {
    const { setDevServerOriginTrusted } = await import('../ipc/ipc-validators.js');
    setDevServerOriginTrusted(true);
    h.openExternal.mockClear();
    registerRequestOAuthIPC();
  });

  it('cancel ends only the sign-in of the window that asked', async () => {
    const first = call('oauth:signIn')(senderOf(1), input);
    const second = call('oauth:signIn')(senderOf(2), input);
    await vi.waitFor(() => expect(h.openExternal).toHaveBeenCalledTimes(2));
    await call('oauth:cancelSignIn')(senderOf(1));
    await expect(first).resolves.toEqual({ ok: false, error: 'Authorization was cancelled' });
    await expect(Promise.race([second, Promise.resolve('waiting')])).resolves.toBe('waiting');
    await call('oauth:cancelSignIn')(senderOf(2));
    await expect(second).resolves.toMatchObject({ ok: false });
  });

  it('a new sign-in replaces the one before it', async () => {
    const first = call('oauth:signIn')(senderOf(3), input);
    await vi.waitFor(() => expect(h.openExternal).toHaveBeenCalledTimes(1));
    const second = call('oauth:signIn')(senderOf(3), input);
    await expect(first).resolves.toMatchObject({ ok: false });
    await call('oauth:cancelSignIn')(senderOf(3));
    await expect(second).resolves.toMatchObject({ ok: false });
  });

  it('refuses a page that is not the app', async () => {
    await expect(
      call('oauth:signIn')(senderOf(4, 'https://evil.example.test/'), input)
    ).rejects.toThrow();
    expect(h.openExternal).not.toHaveBeenCalled();
  });
});
