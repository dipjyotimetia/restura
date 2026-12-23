import { describe, expect, it } from 'vitest';
import { fitToBudget, MAX_BODY_CHARS, measureExchange, withoutContents } from '../session-budget';
import { sessionToHar } from '../to-har';
import { sessionToOpenCollection } from '../to-opencollection';
import type { CapturedExchange } from '../types';

const exchange = (id: string, responseText: string): CapturedExchange => ({
  id,
  protocol: 'rest',
  method: 'GET',
  url: 'https://a.test/',
  startedAt: 0,
  request: { headers: [] },
  response: { status: 200, headers: [], body: { text: responseText } },
});

describe('session budget', () => {
  it('returns the session unchanged when it fits', () => {
    const exchanges = [exchange('1', 'a'), exchange('2', 'b')];
    expect(fitToBudget(exchanges.map(measureExchange))).toEqual({ exchanges, trimmed: false });
  });

  it('cuts one oversized body and marks it', () => {
    const { exchange: cut } = measureExchange(exchange('1', 'x'.repeat(MAX_BODY_CHARS + 1)));
    expect(cut.response?.body?.text).toHaveLength(MAX_BODY_CHARS);
    expect(cut.response?.body?.truncated).toBe(true);
  });

  it('leaves out a request body it would have to cut, and says so', () => {
    const big = exchange('1', '');
    big.method = 'POST';
    big.request.body = { text: 'x'.repeat(MAX_BODY_CHARS + 1), mimeType: 'text/plain' };
    const measured = measureExchange(big);
    expect(measured.exchange.request.body).toEqual({ mimeType: 'text/plain', truncated: true });
    expect(fitToBudget([measured]).trimmed).toBe(true);
    const session = { id: 's', createdAt: 0, exchanges: [measured.exchange] };
    const item = sessionToOpenCollection(session).items[0];
    expect(JSON.stringify(item)).toContain('too large to keep');
    expect(item).not.toHaveProperty('http.body');
    expect(JSON.stringify(sessionToHar(session))).toContain('Body too large to keep');
  });

  it('strips an exchange to its request line, status and headers', () => {
    const full = exchange('1', 'secret');
    full.frames = [{ at: 1, direction: 'sent', payload: { text: 'secret' } }];
    expect(JSON.stringify(withoutContents(full))).not.toContain('secret');
    expect(withoutContents(full).response?.status).toBe(200);
  });

  it('drops the oldest payloads first and keeps every request', () => {
    const measured = ['1', '2', '3'].map((id) => measureExchange(exchange(id, 'x'.repeat(1000))));
    const { exchanges, trimmed } = fitToBudget(measured, 2900);
    expect(trimmed).toBe(true);
    expect(exchanges.map((ex) => ex.id)).toEqual(['1', '2', '3']);
    expect(exchanges[0]?.response).toMatchObject({ status: 200, body: { truncated: true } });
    expect(exchanges[2]?.response?.body?.text).toHaveLength(1000);
  });

  it('drops the oldest requests only when the requests alone do not fit', () => {
    const measured = ['1', '2', '3'].map((id) => measureExchange(exchange(id, '')));
    const budget = (measured[0]?.requestBytes ?? 0) * 2 + 1;
    expect(fitToBudget(measured, budget).exchanges.map((ex) => ex.id)).toEqual(['2', '3']);
  });

  it('keeps the newest frames of a socket that does not fit', () => {
    const frames = Array.from({ length: 10 }, (_, at) => ({
      direction: 'received' as const,
      payload: { text: 'x'.repeat(100) },
      at,
    }));
    const { response: _response, ...rest } = exchange('1', '');
    const measured = measureExchange({ ...rest, frames });
    const [cut] = fitToBudget([measured], measured.requestBytes + 500).exchanges;
    expect(cut?.frames?.at(-1)?.at).toBe(9);
    expect(cut?.frames?.length).toBeLessThan(10);
    expect(cut?.framesTruncated).toBe(true);
  });
});
