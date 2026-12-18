import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/store/useRequestStore', () => ({ useRequestStore: { getState: vi.fn() } }));
vi.mock('@/store/useEnvironmentStore', () => ({ useEnvironmentStore: { getState: vi.fn() } }));
vi.mock('@/store/useHistoryStore', () => ({ useHistoryStore: { getState: vi.fn() } }));

import { captureActive } from '@/features/ai/lib/contextSnapshot';
import { buildMessages } from '@/features/ai/lib/promptBuilder';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';

const request = { type: 'http', method: 'GET', url: 'https://api/users', headers: [] };
const response = (id: string, status: number, body: string) => ({
  id,
  requestId: 'r',
  status,
  statusText: '',
  headers: {},
  body,
});

beforeEach(() => {
  vi.mocked(useEnvironmentStore.getState).mockReturnValue({
    activeEnvironmentId: null,
    environments: [],
  } as never);
  vi.mocked(useRequestStore.getState).mockReturnValue({
    activeTabId: 't1',
    tabs: [{ id: 't1', request, response: response('now', 500, '{"error":"boom"}') }],
  } as never);
  vi.mocked(useHistoryStore.getState).mockReturnValue({
    history: [
      { id: 'h0', request, response: response('old', 200, '{"v":0}'), timestamp: 1 },
      { id: 'h1', request, response: response('prev', 200, '{"v":1}'), timestamp: 2 },
      { id: 'h2', request, response: response('now', 500, '{"error":"boom"}'), timestamp: 3 },
      {
        id: 'h3',
        request: { ...request, url: 'https://api/other' },
        response: response('x', 404, ''),
        timestamp: 4,
      },
    ],
  } as never);
});

describe('previous response for the diff explainer', () => {
  it('is left out unless asked for', () => {
    expect(captureActive().previousResponse).toBeUndefined();
  });

  it('picks the newest earlier response to the same request', () => {
    const snap = captureActive(undefined, { withPreviousResponse: true });
    expect(snap.previousResponse).toMatchObject({ status: 200, body: '{"v":1}', capturedAt: 2 });
  });

  it('renders the previous response fenced as untrusted data', () => {
    const snap = captureActive(undefined, { withPreviousResponse: true });
    const content =
      buildMessages({ snapshot: snap, priorTurns: [], userText: 'diff', rawMode: false }).at(-1)
        ?.content ?? '';
    expect(content).toContain('PREVIOUS RESPONSE to the same request');
    expect(content).toContain('previous-response-body');
    expect(content).toContain('{"v":1}');
  });

  it('matches a stored URL whose literal credentials history stripped', () => {
    const secretRequest = { ...request, url: 'https://api/users?api_key=abc123&page=2' };
    vi.mocked(useRequestStore.getState).mockReturnValue({
      activeTabId: 't1',
      tabs: [{ id: 't1', request: secretRequest, response: response('now', 500, '') }],
    } as never);
    vi.mocked(useHistoryStore.getState).mockReturnValue({
      history: [
        {
          id: 'h1',
          request: { ...request, url: 'https://api/users?api_key=&page=2' },
          response: response('prev', 200, '{"v":1}'),
          timestamp: 2,
        },
      ],
    } as never);
    const snap = captureActive(undefined, { withPreviousResponse: true });
    expect(snap.previousResponse).toMatchObject({ status: 200 });
  });

  it('prefers the same saved request over another one on the same URL', () => {
    const saved = { ...request, id: 'req-a', method: 'POST' };
    vi.mocked(useRequestStore.getState).mockReturnValue({
      activeTabId: 't1',
      tabs: [{ id: 't1', request: saved, response: response('now', 500, '') }],
    } as never);
    vi.mocked(useHistoryStore.getState).mockReturnValue({
      history: [
        { id: 'h1', request: saved, response: response('mine', 201, 'a'), timestamp: 1 },
        {
          id: 'h2',
          request: { ...saved, id: 'req-b' },
          response: response('other', 400, 'b'),
          timestamp: 5,
        },
      ],
    } as never);
    const snap = captureActive(undefined, { withPreviousResponse: true });
    expect(snap.previousResponse).toMatchObject({ status: 201, body: 'a' });
  });

  it('skips entries without a response and handles sparse history requests', () => {
    vi.mocked(useHistoryStore.getState).mockReturnValue({
      history: [
        { id: 'h0', request, timestamp: 1 },
        { id: 'h1', request: {}, response: response('x', 200, ''), timestamp: 2 },
        {
          id: 'h2',
          request,
          response: { ...response('p', 204, ''), body: undefined },
          timestamp: 3,
        },
        { id: 'h3', request, response: response('older', 200, 'old'), timestamp: 0 },
      ],
    } as never);
    const snap = captureActive(undefined, { withPreviousResponse: true });
    expect(snap.previousResponse).toMatchObject({ status: 204, body: '' });
  });

  it('keeps the newest of several entries for the same saved request', () => {
    const saved = { ...request, id: 'req-a' };
    vi.mocked(useRequestStore.getState).mockReturnValue({
      activeTabId: 't1',
      tabs: [{ id: 't1', request: saved }],
    } as never);
    vi.mocked(useHistoryStore.getState).mockReturnValue({
      history: [
        { id: 'h1', request: saved, response: response('a', 200, 'new'), timestamp: 5 },
        { id: 'h2', request: saved, response: response('b', 200, 'old'), timestamp: 1 },
      ],
    } as never);
    const snap = captureActive(undefined, { withPreviousResponse: true });
    expect(snap.previousResponse?.body).toBe('new');
  });

  it('finds nothing when no entry matches', () => {
    vi.mocked(useHistoryStore.getState).mockReturnValue({ history: [] } as never);
    expect(
      captureActive(undefined, { withPreviousResponse: true }).previousResponse
    ).toBeUndefined();
  });
});
