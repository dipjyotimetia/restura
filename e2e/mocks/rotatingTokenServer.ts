import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What the server saw, in order. */
export interface RotatingTokenServer {
  url: string;
  /** Refresh tokens spent, oldest first. */
  spent: () => string[];
  /** `Authorization` of each API request with its path. */
  calls: () => Array<{ path: string; authorization: string | undefined }>;
  /** True once a spent refresh token came back: the login is over. */
  revoked: () => boolean;
  close: () => Promise<void>;
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
}

function answer(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * A login server as Auth0, Okta and Entra set it up: a refresh replaces the
 * refresh token, and a replaced one that comes back ends the login. It takes the
 * client only from the Basic header, answers slowly, and issues access tokens
 * that are always about to expire, so every send refreshes. Any other path
 * wants the newest or the one before it; `/events` is an event stream.
 */
export async function startRotatingTokenServer(
  options: { client: { id: string; secret: string }; delayMs?: number } = {
    client: { id: 'desk', secret: 's3cret' },
  }
): Promise<RotatingTokenServer> {
  const { client, delayMs = 400 } = options;
  const basic = `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`;
  const spent: string[] = [];
  const calls: Array<{ path: string; authorization: string | undefined }> = [];
  let generation = 0;
  let revoked = false;

  const server = createServer(async (req, res) => {
    const path = req.url ?? '/';
    if (path !== '/token') {
      const { authorization } = req.headers;
      calls.push({ path, authorization });
      const known = [generation, generation - 1].some((n) => authorization === `Bearer at-${n}`);
      if (revoked || !known) return answer(res, 401, { error: 'invalid_token' });
      if (path !== '/events') return answer(res, 200, { authorization });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: hello ${authorization}\n\n`);
      return;
    }
    const params = await form(req);
    if (req.headers.authorization !== basic || params.has('client_id')) {
      return answer(res, 401, { error: 'invalid_client' });
    }
    if (params.get('grant_type') === 'refresh_token') {
      const used = params.get('refresh_token') ?? '';
      spent.push(used);
      if (used !== `rt-${generation}`) revoked = true;
    }
    if (revoked) return answer(res, 400, { error: 'invalid_grant' });
    generation += 1;
    const issued = generation;
    // The old token is gone now, whether or not the client waits for the answer.
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    answer(res, 200, {
      access_token: `at-${issued}`,
      refresh_token: `rt-${issued}`,
      token_type: 'Bearer',
      expires_in: 30,
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    spent: () => [...spent],
    calls: () => [...calls],
    revoked: () => revoked,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
