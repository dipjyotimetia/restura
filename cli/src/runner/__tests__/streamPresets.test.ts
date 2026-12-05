import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadCollection } from '../collectionLoader';

/**
 * WebSocket / Socket.IO connections (#1209): a native OC `websocket` item and a
 * root `x-restura-socketio` entry. WebSocket is runnable in the CLI (#881);
 * Socket.IO is not, so it is skipped with a notice and a `skipped` entry with
 * a reason, while every other request still runs.
 */
const BUNDLED = `opencollection: "1.0.0"
info:
  name: Mixed
bundled: true
items:
  - info:
      type: http
      name: Health
    http:
      method: GET
      url: https://api.example.com/health
  - info:
      name: Live
    items:
      - info:
          type: websocket
          name: Feed
        websocket:
          url: wss://echo.example.com
extensions:
  x-restura-socketio:
    - info: { type: socketio, name: Chat }
      socketio:
        url: https://chat.example.com
`;

describe('loadCollection with WebSocket / Socket.IO items', () => {
  let dir: string;
  let file: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'restura-stream-'));
    file = join(dir, 'mixed.yaml');
    await writeFile(file, BUNDLED, 'utf8');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('loads WebSocket as runnable and skips Socket.IO with a notice and a reason', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const result = await loadCollection(file);
      expect(result.requests.map((r) => [r.type, r.request.name])).toEqual([
        ['http', 'Health'],
        ['websocket', 'Feed'],
      ]);
      expect(result.skipped).toEqual([
        expect.objectContaining({ name: 'Chat', type: 'socketio', path: 'Chat' }),
      ]);
      expect(result.skipped?.[0]?.reason).toMatch(/Socket\.IO/);
      const notices = stderr.mock.calls.map((call) => String(call[0]));
      expect(notices).toEqual(
        expect.arrayContaining([expect.stringContaining('skipping Socket.IO preset "Chat"')])
      );
    } finally {
      stderr.mockRestore();
    }
  });
});
