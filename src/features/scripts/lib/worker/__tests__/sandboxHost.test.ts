import { describe, expect, it, vi } from 'vitest';
import type { FromWorker } from '../protocol';
import { createSandboxHost } from '../sandboxHost';

const cookie = (key: string) => ({
  id: key,
  key,
  value: '1',
  domain: 'a.test',
  path: '/',
  secure: false,
  httpOnly: false,
});

describe('createSandboxHost', () => {
  it('a copy of the jar taken before a write arrived does not undo that write', async () => {
    const posted: FromWorker[] = [];
    const send = createSandboxHost((message) => posted.push(message));
    const next = (type: FromWorker['type']) =>
      vi.waitFor(() => {
        const found = posted.find((m) => m.type === type);
        if (!found) throw new Error(`no ${type} yet`);
        return found;
      });
    send({
      type: 'run',
      keep: false,
      options: {},
      bridges: ['vault'],
      cookies: { cookies: [cookie('old')] },
      context: { request: { url: 'http://a.test/', method: 'GET', headers: {} } },
      script: `
        const slow = pm.vault.get('slow');
        await pm.vault.get('fast');
        pm.cookies.jar().set('http://a.test/', 'mine', '1');
        await slow;
        pm.environment.set('names', pm.cookies.toJSON().map((c) => c.name).sort().join());`,
    });
    await vi.waitFor(() => expect(posted.filter((m) => m.type === 'call')).toHaveLength(2));
    const cookies = { cookies: [cookie('old'), cookie('new')] };
    send({ type: 'reply', id: 2, value: 'v', cookieWrites: 0 });
    await next('cookie');
    // Sent before the window saw the write above.
    send({ type: 'reply', id: 1, value: 'v', cookies, cookieWrites: 0 });
    expect(await next('done')).toMatchObject({
      result: { errors: [], variables: { names: 'mine,new,old' } },
    });
  });

  it('answers a ping, ignores a reply nobody waits for, and reports a sandbox that broke', async () => {
    const posted: FromWorker[] = [];
    const send = createSandboxHost((message) => posted.push(message));
    send({ type: 'ping' });
    send({ type: 'reply', id: 9, value: 1, cookies: { cookies: [] }, cookieWrites: 0 });
    send({ type: 'reply', id: 9, error: 'late', cookieWrites: 0 });
    send({ type: 'close' });
    expect(posted).toEqual([{ type: 'pong' }]);
    send({ type: 'run', keep: true, bridges: [], context: {}, script: '1' });
    await vi.waitFor(() => expect(posted[1]).toMatchObject({ type: 'failed' }));
  });
});
