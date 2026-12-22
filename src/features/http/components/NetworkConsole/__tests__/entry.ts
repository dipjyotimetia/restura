import type { ConsoleEntry } from '@/store/useConsoleStore';

/** A captured HTTP request that answered 200. */
export const entry = (id: string, patch: Record<string, unknown> = {}): ConsoleEntry =>
  ({
    id,
    timestamp: 1_000,
    protocol: 'http',
    request: { method: 'GET', url: `https://api.test/${id}`, headers: {} },
    response: response(id),
    ...patch,
  }) as unknown as ConsoleEntry;

export const response = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  requestId: id,
  status: 200,
  statusText: 'OK',
  headers: { 'x-a': '1' },
  body: `body of ${id}`,
  size: 3,
  time: 4,
  timestamp: 1,
  ...patch,
});
