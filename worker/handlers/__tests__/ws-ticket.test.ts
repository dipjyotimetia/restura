// @vitest-environment node
/** The ws-ticket store is bounded in count and bytes, so pending tickets cannot exhaust memory. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../env';
import {
  consumeTicket,
  MAX_PENDING_TICKETS,
  MAX_TICKET_STORE_BYTES,
  resetWsTickets,
  wsTicket,
} from '../ws-ticket';

const app = new Hono<{ Bindings: Env }>().post('/t', wsTicket);

function mint(body: Record<string, unknown> = { target: 'wss://echo.example.com/socket' }) {
  return app.request(
    '/t',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    {}
  );
}

beforeEach(() => resetWsTickets());
afterEach(() => {
  vi.useRealTimers();
  resetWsTickets();
});

describe('ws-ticket store caps', () => {
  it('issues a single-use ticket', async () => {
    const res = await mint();
    expect(res.status).toBe(200);
    const { ticket } = (await res.json()) as { ticket: string };
    expect(consumeTicket(ticket)).toMatchObject({ target: 'wss://echo.example.com/socket' });
    expect(consumeTicket(ticket)).toBeNull();
  });

  it(`refuses with 503 past ${MAX_PENDING_TICKETS} pending tickets`, async () => {
    for (let i = 0; i < MAX_PENDING_TICKETS; i++) expect((await mint()).status).toBe(200);
    const full = await mint();
    expect(full.status).toBe(503);
    expect(full.headers.get('retry-after')).toBe('30');
  });

  it('bounds the bytes held, not only the count', async () => {
    // ~240 KB of header values per ticket.
    const headers = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`x-h${i}`, 'v'.repeat(8000)])
    );
    let issued = 0;
    while ((await mint({ target: 'wss://echo.example.com/socket', headers })).status === 200) {
      issued++;
      if (issued > MAX_PENDING_TICKETS) break;
    }
    expect(issued).toBeGreaterThan(0);
    expect(issued).toBeLessThan(MAX_PENDING_TICKETS);
    expect(issued * 240_000).toBeLessThanOrEqual(MAX_TICKET_STORE_BYTES);
  });

  it('frees expired tickets when the store is full', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    for (let i = 0; i < MAX_PENDING_TICKETS; i++) await mint();
    expect((await mint()).status).toBe(503);
    vi.setSystemTime(Date.now() + 31_000);
    expect((await mint()).status).toBe(200);
  });

  it('frees the budget of a consumed ticket', async () => {
    const tickets: string[] = [];
    for (let i = 0; i < MAX_PENDING_TICKETS; i++) {
      tickets.push(((await (await mint()).json()) as { ticket: string }).ticket);
    }
    expect((await mint()).status).toBe(503);
    consumeTicket(tickets[0] ?? '');
    expect((await mint()).status).toBe(200);
  });
});
