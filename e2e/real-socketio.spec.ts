import { io as ioClient } from 'socket.io-client';
import { expect, test } from './fixtures/servers';
import { switchMode } from './utils/selectors';

/**
 * Real Socket.IO server with three namespaces:
 *   /        — echoes each event back as `<event>:echo` with the same args
 *               (and replies via ack callback if the client passes one).
 *   /chat    — broadcasts events to peers in the namespace.
 *   /admin   — rejects connections without `auth.token === 'admin-token'`.
 *
 * The browser path uses the bundled `socket.io-client` directly. Custom
 * `extraHeaders` are ignored on the WebSocket transport in browsers, so the
 * header-related checks rely on auth/query (which DO flow through).
 */
test.describe('Real Socket.IO server', () => {
  test('UI connects to default namespace, emits, sees the echoed event', async ({
    app: page,
    servers,
  }) => {
    await switchMode(page, 'socketio');

    const urlField = page.getByRole('textbox', { name: 'Socket.IO server URL' });
    await urlField.fill(servers.socketio.url);

    // Default namespace ("/") is already set. Connect.
    await page.getByRole('button', { name: 'Connect', exact: true }).click();

    // Once connected, the button offers to disconnect.
    await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // Emit a `message` event with the default args `"hello"`.
    await page.getByRole('button', { name: /^Emit$/ }).click();

    // The echo arrives as `message:echo`.
    await expect
      .poll(
        () =>
          servers.socketio
            .receivedEvents()
            .some((e) => e.eventName === 'message' && e.namespace === '/'),
        { timeout: 10_000 }
      )
      .toBe(true);

    // The received row appears in the UI.
    await expect(page.getByText('message:echo').first()).toBeVisible({ timeout: 10_000 });

    expect(servers.socketio.connectionCount()).toBeGreaterThanOrEqual(1);

    await page
      .getByRole('button', { name: /Disconnect/i })
      .first()
      .click()
      .catch(() => {});
  });

  test('Wire: socket.io-client round-trips through default namespace', async ({ servers }) => {
    const socket = ioClient(servers.socketio.url, {
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      const echoed = await new Promise<string>((resolve, reject) => {
        socket.on('greet:echo', (msg: string) => resolve(msg));
        socket.on('connect_error', reject);
        socket.on('connect', () => socket.emit('greet', 'hi-from-test'));
      });
      expect(echoed).toBe('hi-from-test');
      expect(
        servers.socketio
          .receivedEvents()
          .some(
            (e) => e.namespace === '/' && e.eventName === 'greet' && e.args[0] === 'hi-from-test'
          )
      ).toBe(true);
    } finally {
      socket.disconnect();
    }
  });

  test('Wire: ack callback round-trips through the default namespace', async ({ servers }) => {
    const socket = ioClient(servers.socketio.url, {
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      const ack = await new Promise<unknown>((resolve, reject) => {
        socket.on('connect_error', reject);
        socket.on('connect', () => {
          socket.emit('rpc', { method: 'add', params: [1, 2] }, (reply: unknown) => resolve(reply));
        });
      });
      expect(ack).toEqual({ ack: true, original: { method: 'add', params: [1, 2] } });
    } finally {
      socket.disconnect();
    }
  });

  test('Wire: /chat namespace broadcasts events to peers', async ({ servers }) => {
    const peerA = ioClient(`${servers.socketio.url}/chat`, {
      transports: ['websocket'],
      reconnection: false,
    });
    const peerB = ioClient(`${servers.socketio.url}/chat`, {
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await Promise.all([
        new Promise<void>((res, rej) => {
          peerA.on('connect', () => res());
          peerA.on('connect_error', rej);
        }),
        new Promise<void>((res, rej) => {
          peerB.on('connect', () => res());
          peerB.on('connect_error', rej);
        }),
      ]);

      const seenByB = new Promise<string>((resolve) =>
        peerB.once('chat', (msg: string) => resolve(msg))
      );
      peerA.emit('chat', 'hello-peers');

      await expect(seenByB).resolves.toBe('hello-peers');
      expect(
        servers.socketio
          .receivedEvents()
          .some(
            (e) => e.namespace === '/chat' && e.eventName === 'chat' && e.args[0] === 'hello-peers'
          )
      ).toBe(true);
    } finally {
      peerA.disconnect();
      peerB.disconnect();
    }
  });

  test('Wire: /admin namespace rejects connections without the right auth token', async ({
    servers,
  }) => {
    const bad = ioClient(`${servers.socketio.url}/admin`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: 'wrong-token' },
    });
    try {
      const err = await new Promise<Error>((resolve) => {
        bad.on('connect_error', (e: Error) => resolve(e));
        bad.on('connect', () => resolve(new Error('unexpectedly connected')));
      });
      expect(err.message).toMatch(/forbidden/i);
    } finally {
      bad.disconnect();
    }

    // Now connect with the correct token and verify the admin namespace responds.
    const good = ioClient(`${servers.socketio.url}/admin`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: 'admin-token' },
    });
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        good.on('connect_error', reject);
        good.on('connect', () => good.emit('ping', 'hello-admin'));
        good.on('ping:admin-ack', (msg: string) => resolve(msg));
      });
      expect(reply).toBe('hello-admin');
      expect(servers.socketio.lastAuth()).toEqual({ token: 'admin-token' });
    } finally {
      good.disconnect();
    }
  });

  test('UI: emits an event after connecting', async ({ app: page, servers }) => {
    await switchMode(page, 'socketio');

    await page.getByRole('textbox', { name: 'Socket.IO server URL' }).fill(servers.socketio.url);

    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    await page.getByRole('textbox', { name: 'Event name' }).fill('greet');
    await page.getByRole('textbox', { name: /Emit arguments \(JSON\)/i }).fill('"hi-from-ui"');
    await page.getByRole('button', { name: /^Emit$/ }).click();

    await expect
      .poll(
        () => {
          return servers.socketio
            .receivedEvents()
            .some(
              (e) => e.namespace === '/' && e.eventName === 'greet' && e.args[0] === 'hi-from-ui'
            );
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    await page
      .getByRole('button', { name: /Disconnect/i })
      .first()
      .click()
      .catch(() => {});
  });

  test('UI: answers a server-requested acknowledgement', async ({ app: page, servers }) => {
    await switchMode(page, 'socketio');

    await page.getByRole('textbox', { name: 'Socket.IO server URL' }).fill(servers.socketio.url);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // `request-ack` makes the mock emit `question` with an ack callback.
    await page.getByRole('textbox', { name: 'Event name' }).fill('request-ack');
    await page.getByRole('textbox', { name: /Emit arguments \(JSON\)/i }).fill('"are you there?"');
    await page.getByRole('button', { name: /^Emit$/ }).click();

    const row = page.getByTestId('socketio-event-row').filter({ hasText: 'question' }).first();
    await expect(row).toContainText('Needs ack', { timeout: 10_000 });
    await row.click();

    const reply = page.getByTestId('socketio-ack-reply');
    await reply.getByRole('textbox', { name: /Acknowledgement arguments/ }).fill('[{"answer":42}]');
    await reply.getByRole('button', { name: /Send ack/ }).click();

    await expect
      .poll(() => servers.socketio.serverAckReplies(), { timeout: 10_000 })
      .toEqual([[{ answer: 42 }]]);
    await expect(row).toContainText('Ack sent');

    await page
      .getByRole('button', { name: /Disconnect/i })
      .first()
      .click()
      .catch(() => {});
  });
});
