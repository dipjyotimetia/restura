/**
 * SSE and WebSocket test scripts see the captured events: `pm.response.messages`
 * holds every inbound payload (JSON parsed) and the body holds the raw payloads,
 * so stream assertions can pass, and negative ones can fail.
 */
import type { SseRequest } from '@shared/types';
import { describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../collectionLoader';
import type { ExecuteOutcome } from '../executors/types';
import { runTestScript } from '../scriptRunner';

const runCtx = { collectionVars: {}, iterationData: {}, iteration: 0, iterationCount: 1 };

function sseItem(): LoadedRequest {
  const request: SseRequest = {
    id: 's1',
    name: 'Stream',
    type: 'sse',
    url: 'http://127.0.0.1:1/events',
    headers: [],
    params: [],
    auth: { type: 'none' },
  };
  return { relativePath: 'a.sse', folderPath: [], type: 'sse', request };
}

function wsItem(): LoadedRequest {
  return {
    relativePath: 'a.ws',
    folderPath: [],
    type: 'websocket',
    request: {
      id: 'w1',
      name: 'Socket',
      type: 'websocket',
      url: 'ws://127.0.0.1:1/',
      protocols: [],
      headers: [],
      message: { body: '' },
      templates: [],
    },
  } as unknown as LoadedRequest;
}

function outcome(events: ExecuteOutcome['streamEvents'], status = 200): ExecuteOutcome {
  return { status, passed: true, durationMs: 5, bodyBytes: 10, streamEvents: events };
}

describe('CLI stream test scripts', () => {
  it('exposes SSE events as messages and body', async () => {
    const test = await runTestScript(
      `
      rs.test('count', () => rs.expect(rs.response.messages.count()).to.equal(2));
      rs.test('parsed', () => rs.expect(rs.response.messages.idx(0).n).to.equal(1));
      rs.test('text kept', () => rs.expect(rs.response.messages.idx(1)).to.equal('done'));
      rs.test('body', () => rs.expect(rs.response.text()).to.include('done'));
      rs.test('negative', () => rs.expect(rs.response.text()).to.not.include('missing'));
      `,
      sseItem(),
      outcome([
        { event: 'message', data: '{"n":1}', timestamp: 1 },
        { event: 'end', data: 'done', timestamp: 2 },
      ]),
      {},
      runCtx
    );
    expect(test.errors).toEqual([]);
    expect(test.assertions.map((a) => a.passed)).toEqual([true, true, true, true, true]);
  });

  it('a negative assertion on missing SSE content fails', async () => {
    const test = await runTestScript(
      `rs.test('absent', () => rs.expect(rs.response.text()).to.not.include('hello'));`,
      sseItem(),
      outcome([{ event: 'message', data: 'hello', timestamp: 1 }]),
      {},
      runCtx
    );
    expect(test.assertions.map((a) => a.passed)).toEqual([false]);
  });

  it('exposes WebSocket frames, without the open/close markers', async () => {
    const test = await runTestScript(
      `
      rs.test('count', () => rs.expect(rs.response.messages.count()).to.equal(1));
      rs.test('json', () => rs.expect(rs.response.json().ok).to.equal(true));
      `,
      wsItem(),
      outcome(
        [
          { event: 'open', data: '', timestamp: 1 },
          { event: 'message', data: '{"ok":true}', timestamp: 2 },
          { event: 'close', data: '', timestamp: 3 },
        ],
        101
      ),
      {},
      runCtx
    );
    expect(test.errors).toEqual([]);
    expect(test.assertions.map((a) => a.passed)).toEqual([true, true]);
  });
});
