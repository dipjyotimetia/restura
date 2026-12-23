import { describe, expect, it } from 'vitest';
import { fitToBudget, MAX_BODY_CHARS, measureExchange } from '../session-budget';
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
