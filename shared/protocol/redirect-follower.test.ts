import { describe, expect, it, vi } from 'vitest';
import { followRedirects } from './redirect-follower';
import type { FetcherRequest, FetcherResponse } from './types';

const start = (): FetcherRequest => ({
  url: 'https://api.example.com/start',
  method: 'GET',
  headers: {},
  body: undefined,
  signal: new AbortController().signal,
});

function response(status: number, headers: Record<string, string>, onCancel: () => void) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('hop body'));
    },
    cancel: onCancel,
  });
  const res: FetcherResponse = {
    status,
    statusText: '',
    headers,
    text: async () => 'hop body',
    contentLengthHeader: null,
    body,
  };
  return res;
}

describe('followRedirects releases intermediate hop bodies', () => {
  it('cancels each redirect response body before fetching the next hop', async () => {
    const cancels = [vi.fn(), vi.fn(), vi.fn()];
    const order: string[] = [];
    const fetcher = vi.fn(async (req: FetcherRequest) => {
      order.push(`fetch ${req.url}`);
      const hop = fetcher.mock.calls.length - 1;
      const cancel = () => {
        order.push(`cancel ${hop}`);
        cancels[hop]?.();
      };
      return hop < 2
        ? response(302, { location: `https://api.example.com/hop${hop + 1}` }, cancel)
        : response(200, {}, cancel);
    });

    const final = await followRedirects(start(), fetcher, { allowLocalhost: false });

    expect(final.status).toBe(200);
    expect(cancels[0]).toHaveBeenCalledTimes(1);
    expect(cancels[1]).toHaveBeenCalledTimes(1);
    expect(cancels[2]).not.toHaveBeenCalled();
    expect(order).toEqual([
      'fetch https://api.example.com/start',
      'cancel 0',
      'fetch https://api.example.com/hop1',
      'cancel 1',
      'fetch https://api.example.com/hop2',
    ]);
  });

  it('returns a final 3xx without Location even when the hop budget is spent', async () => {
    const fetcher = vi.fn(async () => {
      const hop = fetcher.mock.calls.length - 1;
      // One hop allowed: start -> hop1 (302 + Location), then hop1 answers a
      // 302 with no Location, which is a final response, not a redirect.
      return hop === 0
        ? response(302, { location: 'https://api.example.com/hop1' }, vi.fn())
        : response(302, {}, vi.fn());
    });
    const final = await followRedirects(start(), fetcher, {
      allowLocalhost: false,
      maxRedirects: 1,
    });
    expect(final.status).toBe(302);
  });

  it('cancels the unreturned 3xx body when the redirect is refused', async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn(async () =>
      response(302, { location: 'http://169.254.169.254/latest/meta-data' }, cancel)
    );
    await expect(followRedirects(start(), fetcher, { allowLocalhost: false })).rejects.toThrow(
      /Redirect blocked/
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('followRedirects — 303 keeps HEAD', () => {
  it('follows a 303 on HEAD with HEAD (RFC 9110 §15.4.4), other methods with GET', async () => {
    const methods = async (method: string) => {
      const seen: string[] = [];
      const fetcher = vi.fn(async (req: FetcherRequest) => {
        seen.push(req.method);
        return seen.length === 1
          ? response(303, { location: 'https://api.example.com/other' }, () => {})
          : response(200, {}, () => {});
      });
      await followRedirects({ ...start(), method }, fetcher, { allowLocalhost: false });
      return seen;
    };
    expect(await methods('HEAD')).toEqual(['HEAD', 'HEAD']);
    expect(await methods('POST')).toEqual(['POST', 'GET']);
  });
});

describe('nextHop URL checks', () => {
  const ok = (): FetcherResponse => ({
    status: 200,
    statusText: 'OK',
    headers: {},
    text: async () => '',
    contentLengthHeader: '0',
  });
  const redirectTo = (location: string): FetcherResponse => ({
    status: 302,
    statusText: 'Found',
    headers: { location },
    text: async () => '',
    contentLengthHeader: '0',
  });

  it('follows a redirect whose query makes the URL longer than 2048 characters', async () => {
    const longQuery = `q=${'a'.repeat(5000)}`;
    const urls: string[] = [];
    const fetcher = vi.fn(async (req: FetcherRequest) => {
      urls.push(req.url);
      return urls.length === 1 ? redirectTo(`/next?${longQuery}`) : ok();
    });
    const final = await followRedirects(start(), fetcher, { allowLocalhost: false });
    expect(final.status).toBe(200);
    expect(urls[1]).toBe(`https://api.example.com/next?${longQuery}`);
  });

  it('refuses a pre-query part over 2048 characters without calling it a private target', async () => {
    const fetcher = vi.fn(async () => redirectTo(`/${'p'.repeat(3000)}`));
    const err = await followRedirects(start(), fetcher, { allowLocalhost: false }).catch((e) => e);
    expect(err.message).toMatch(/maximum length of 2048/);
    expect(err.message).not.toMatch(/private\/internal/);
  });

  it('refuses a redirect URL over the proxy URL cap', async () => {
    const fetcher = vi.fn(async () => redirectTo(`/x?q=${'a'.repeat(70 * 1024)}`));
    const err = await followRedirects(start(), fetcher, { allowLocalhost: false }).catch((e) => e);
    expect(err.message).toMatch(/maximum length of 65536/);
    expect(err.message).not.toMatch(/private\/internal/);
  });

  it('still labels a private redirect target', async () => {
    const fetcher = vi.fn(async () => redirectTo('http://10.0.0.1/'));
    const err = await followRedirects(start(), fetcher, { allowLocalhost: false }).catch((e) => e);
    expect(err.message).toMatch(/private\/internal target/);
  });

  it('strips userinfo from the Location before following it', async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (req: FetcherRequest) => {
      urls.push(req.url);
      return urls.length === 1 ? redirectTo('https://u:secret@api.example.com/next') : ok();
    });
    await followRedirects(start(), fetcher, { allowLocalhost: false });
    expect(urls[1]).toBe('https://api.example.com/next');
  });
});
