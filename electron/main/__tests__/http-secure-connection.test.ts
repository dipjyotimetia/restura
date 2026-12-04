// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const answers = vi.hoisted(() => new Map<string, string>());

vi.mock('node:dns', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns')>();
  const lookup = (
    host: string,
    options: unknown,
    cb: (err: Error | null, address: string, family: number) => void
  ) => {
    const ip = answers.get(host);
    if (ip) cb(null, ip, 4);
    else (actual.lookup as (...a: unknown[]) => void)(host, options, cb);
  };
  return { ...actual, default: { ...actual, lookup }, lookup };
});

import { openSocksSocket } from '../handlers/http-secure-connection';

const proxy = (host: string) => ({ enabled: true, type: 'socks5' as const, host, port: 1080 });

async function attempt(host: string): Promise<Error> {
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 100);
  return openSocksSocket(proxy(host) as never, 'target.test', 443, ctl.signal).then(
    () => new Error('unexpectedly connected'),
    (e: Error) => e
  );
}

describe('openSocksSocket proxy host lookup', () => {
  it('allows a SOCKS proxy hostname that resolves to a private address', async () => {
    answers.set('socks.corp.test', '10.0.0.5');
    const err = await attempt('socks.corp.test');
    expect(err.message).not.toMatch(/private address/);
  });

  it('still refuses a proxy hostname that resolves to cloud metadata', async () => {
    answers.set('evil-proxy.test', '169.254.169.254');
    const err = await attempt('evil-proxy.test');
    expect(err.message).toMatch(/cloud metadata/);
  });
});
