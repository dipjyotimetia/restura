import { describe, expect, it } from 'vitest';
import { redactExchange } from '../secret-extractor';
import type { CapturedExchange } from '../types';

function baseExchange(): CapturedExchange {
  return {
    id: '1',
    protocol: 'rest',
    method: 'GET',
    url: 'https://api.example.com/me',
    startedAt: 0,
    request: {
      headers: [
        { name: 'Accept', value: 'application/json' },
        { name: 'Authorization', value: 'Bearer abcdef123456token' },
        { name: 'Cookie', value: 'session=topsecretvalue123' },
      ],
    },
    response: {
      status: 200,
      headers: [],
      body: {
        text: 'token eyJhbGciOiAns.eyJzdWIiOiAns.signaturepartxyz',
        mimeType: 'text/plain',
      },
    },
  };
}

describe('redactExchange', () => {
  it('replaces denied request headers with placeholders and records secrets', () => {
    const { exchange, secrets } = redactExchange(baseExchange());
    const auth = exchange.request.headers.find((h) => h.name === 'Authorization');
    expect(auth?.value).toMatch(/^\{\{.+\}\}$/);
    expect(auth?.value).not.toContain('abcdef123456token');
    const cookie = exchange.request.headers.find((h) => h.name === 'Cookie');
    expect(cookie?.value).toMatch(/^\{\{.+\}\}$/);
    expect(secrets.length).toBeGreaterThanOrEqual(2);
  });

  it('masks token patterns in response bodies', () => {
    const { exchange } = redactExchange(baseExchange());
    expect(exchange.response?.body?.text).not.toContain('eyJhbGciOiAns');
  });

  it('leaves non-secret headers untouched', () => {
    const { exchange } = redactExchange(baseExchange());
    const accept = exchange.request.headers.find((h) => h.name === 'Accept');
    expect(accept?.value).toBe('application/json');
  });

  it('does not mutate the input exchange', () => {
    const input = baseExchange();
    redactExchange(input);
    const auth = input.request.headers.find((h) => h.name === 'Authorization');
    expect(auth?.value).toBe('Bearer abcdef123456token');
  });

  it('redacts credential query-string parameters in the URL', () => {
    const ex = baseExchange();
    ex.url = 'https://api.example.com/me?access_token=topsecretquerytoken&page=1';
    const { exchange, secrets } = redactExchange(ex);
    expect(exchange.url).not.toContain('topsecretquerytoken');
    expect(exchange.url).toContain('page=1');
    expect(secrets.some((s) => s.name === 'accessToken')).toBe(true);
  });

  it('masks token patterns inside base64-encoded bodies', () => {
    const ex = baseExchange();
    const jwt = 'eyJhbGciOiAns.eyJzdWIiOiAns.signaturepartxyz';
    ex.response = {
      status: 200,
      headers: [],
      body: { base64: btoa(`{"jwt":"${jwt}"}`) },
    };
    const { exchange } = redactExchange(ex);
    const decoded = atob(exchange.response?.body?.base64 ?? '');
    expect(decoded).not.toContain('eyJhbGciOiAns');
  });

  it('masks tokens carried in non-denylisted header values (Location/Referer)', () => {
    const ex = baseExchange();
    ex.url = 'https://api.example.com/authorize';
    ex.request.headers.push({
      name: 'Referer',
      value: 'https://app.example.com/page?access_token=referertokenSECRET&theme=dark',
    });
    ex.response = {
      status: 302,
      headers: [
        {
          name: 'Location',
          value: 'https://app.example.com/cb?code=oauthCODEsecret123&state=xyz',
        },
      ],
    };
    const { exchange } = redactExchange(ex);
    const referer = exchange.request.headers.find((h) => h.name === 'Referer');
    expect(referer?.value).not.toContain('referertokenSECRET');
    expect(referer?.value).toContain('theme=dark');
    const location = exchange.response?.headers.find((h) => h.name === 'Location');
    expect(location?.value).not.toContain('oauthCODEsecret123');
    expect(location?.value).toContain('state=xyz');
  });

  it('masks a bare Bearer/JWT embedded in an arbitrary header value', () => {
    const ex = baseExchange();
    ex.request.headers.push({
      name: 'X-Forwarded-Auth',
      value: 'Bearer eyJhbGciOiAns.eyJzdWIiOiAns.sigbearerheaderxyz',
    });
    const { exchange } = redactExchange(ex);
    const h = exchange.request.headers.find((x) => x.name === 'X-Forwarded-Auth');
    expect(h?.value).not.toContain('eyJhbGciOiAns');
  });

  /** The request body after redaction, with the names it was parameterised with. */
  function redactRequestBody(text: string, contentType: string) {
    const { exchange, secrets } = redactExchange({
      ...baseExchange(),
      method: 'POST',
      request: { headers: [{ name: 'content-type', value: contentType }], body: { text } },
    });
    return { text: exchange.request.body?.text ?? '', names: secrets.map((s) => s.name) };
  }

  it('redacts JSON credentials by field name, whatever the value looks like', () => {
    const { text, names } = redactRequestBody(
      JSON.stringify({
        user: 'ada',
        password: 'p@ss "w0rd"!',
        accessToken: 'short',
        pin: { otp: 123456 },
        nextPageToken: 'x',
        key: 'colour',
        code: 'US',
        tokenCount: 512,
        secret: '',
      }),
      'application/json'
    );
    expect(JSON.parse(text)).toEqual({
      user: 'ada',
      password: '{{password}}',
      accessToken: '{{accessToken}}',
      pin: { otp: '{{otp}}' },
      nextPageToken: 'x',
      key: 'colour',
      code: 'US',
      tokenCount: 512,
      secret: '',
    });
    expect(names).toEqual(['password', 'accessToken', 'otp']);
  });

  it('keeps a JSON body parseable when only a token pattern matches', () => {
    const { text } = redactRequestBody('{"next_page_token":"abcdefghijkl"}', 'application/json');
    expect(JSON.parse(text)).toEqual({ next_page_token: '«redacted»' });
  });

  it('redacts literal arguments of a GraphQL document and nested JSON strings', () => {
    const body = { query: 'mutation { login(name: "ada", password: "p@ss!") { id } }' };
    const { text } = redactRequestBody(JSON.stringify(body), 'application/json');
    expect(JSON.parse(text).query).toBe(
      'mutation { login(name: "ada", password: "{{password}}") { id } }'
    );
    const nested = redactRequestBody(
      JSON.stringify({ payload: JSON.stringify({ secret: 'a!b', n: 1 }) }),
      'application/json'
    );
    expect(JSON.parse(JSON.parse(nested.text).payload)).toEqual({ secret: '{{secret}}', n: 1 });
  });

  it('redacts form fields and leaves the other bytes alone', () => {
    expect(
      redactRequestBody(
        'user=a%20b&password=p%40ss%21&code=xyz&x=1&x=2',
        'application/x-www-form-urlencoded'
      ).text
    ).toBe('user=a%20b&password={{password}}&code={{code}}&x=1&x=2');
  });

  it('redacts text parts of a multipart body but not files', () => {
    const part = (name: string, value: string, extra = '') =>
      `--b1\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n\r\n${value}\r\n`;
    const file = part('secret', 'file body', '; filename="a.txt"');
    const { text } = redactRequestBody(
      `${part('user', 'ada')}${part('password', 'p@ss!')}${file}--b1--\r\n`,
      'multipart/form-data; boundary=b1'
    );
    expect(text).toBe(`${part('user', 'ada')}${part('password', '{{password}}')}${file}--b1--\r\n`);
  });

  it('redacts credentials in the URL userinfo, path and fragment', () => {
    const jwt = 'eyJhbGciOiAns1.eyJzdWIiOiAns2.signaturepartxyz';
    const ex = {
      ...baseExchange(),
      url: `https://ada:pw@a.test/reset/${jwt}#access_token=abc&x=1`,
    };
    const once = redactExchange(ex);
    expect(once.exchange.url).toBe(
      'https://ada:{{password}}@a.test/reset/{{pathToken}}#access_token={{accessToken}}&x=1'
    );
    // A second pass (every export runs one) changes nothing and still names them all.
    const twice = redactExchange(once.exchange);
    expect(twice.exchange).toEqual(once.exchange);
    expect(twice.secrets.map((s) => s.name).sort()).toEqual(once.secrets.map((s) => s.name).sort());
  });

  it('leaves the rest of the query exactly as sent', () => {
    const ex = { ...baseExchange(), url: 'https://a.test/?q=a%20b&token=1&token=2&page_token=c' };
    expect(redactExchange(ex).exchange.url).toBe(
      'https://a.test/?q=a%20b&token={{token}}&token={{token}}&page_token=c'
    );
  });

  it('redacts session and token headers the exact list does not name', () => {
    const ex = baseExchange();
    ex.request.headers = [
      { name: 'X-Session-Id', value: 'abc' },
      { name: 'X-Token', value: 'abc' },
      { name: 'Accept', value: 'text/html' },
    ];
    expect(redactExchange(ex).exchange.request.headers.map((h) => h.value)).toEqual([
      '{{xSessionId}}',
      '{{xToken}}',
      'text/html',
    ]);
  });

  it('redacts form text the browser labelled text/plain', () => {
    const { text } = redactRequestBody('user=a&password=p@ss!w0rd', 'text/plain;charset=UTF-8');
    expect(text).toBe('user=a&password={{password}}');
    const prose = 'the sum a=1 & password=';
    expect(redactRequestBody(prose, 'text/plain').text).toBe(prose);
  });

  it('redacts credentials in lists, value objects and JSON inside a form field', () => {
    const list = redactRequestBody(
      JSON.stringify({
        password: ['p]"1', 'x'],
        secret: { value: 'abc!', kind: 'v1' },
        ids: ['7'],
      }),
      'application/json'
    ).text;
    expect(JSON.parse(list ?? '')).toEqual({
      password: ['{{password}}', '{{password}}'],
      secret: { value: '{{secret}}', kind: 'v1' },
      ids: ['7'],
    });
    const data = encodeURIComponent(JSON.stringify({ password: 'p@ss!', n: 1 }));
    const form = redactRequestBody(`data=${data}&x=1`, 'application/x-www-form-urlencoded').text;
    expect(form).not.toContain('ss!');
    expect(form).toContain('{{password}}');
    expect(form).toMatch(/&x=1$/);
  });

  it.each([
    ['{"credentials":[{"type":"password","value":"pw!"}]}', '"type":"password"'],
    ['{"secret":{"value":"pw!","token":"t1"}}', '{{token}}'],
    ['{"password":{"value":"p}pw!","meta":{"a":"kept"}}}', '"a":"kept"'],
    ['{"password":["pw!",null,[1]],"b":"kept"}', '"b":"kept"'],
  ])('redacts a nested credential and declares it again on export: %s', (body, kept) => {
    const once = redactRequestBody(body, 'application/json');
    expect(once.text).not.toContain('pw!');
    expect(once.text).toContain(kept);
    expect(() => JSON.parse(once.text)).not.toThrow();
    const twice = redactRequestBody(once.text, 'application/json');
    expect(twice.text).toBe(once.text);
    expect([...twice.names].sort()).toEqual([...once.names].sort());
  });

  it.each([
    // An encoded quote after a literal brace is how a browser writes JSON in a query.
    ['filter={%22password%22:%22pw!%22}&b=1', 'b=1'],
    ['q=[draft&password=pw!&sid=pw!&client_secret=pw!', 'q=[draft&'],
    ['note={hi&pin=1234&password=pw!', 'pin=1234'],
    ['a=[b&password=pw!]&c=1', 'a=[b&'],
  ])('is not misled by a bracket in a query or a form: %s', (pairs, kept) => {
    const type = 'application/x-www-form-urlencoded';
    const url = redactExchange({ ...baseExchange(), url: `https://a.test/x?${pairs}` });
    for (const text of [redactRequestBody(pairs, type).text, url.exchange.url]) {
      expect(text).not.toContain('pw!');
      expect(text).toContain(kept);
    }
  });

  it('leaves the ordinary fields of a session or authorization object alone', () => {
    const body = JSON.stringify({
      session: { type: 'realtime', output: ['audio'], tools: [{ schema: { required: ['city'] } }] },
      authorization: { scopes: ['read', 'write'] },
      n: 1,
    });
    const long = body.replace('"n":1', '"n":12345678901234567890');
    expect(redactRequestBody(long, 'application/json').text).toBe(long);
  });

  it.each([
    [{ tokens: { access: 'pw!', refresh: 'pw!', type: 'kept' } }],
    [{ session: { id: 'pw!', user: 'kept' } }],
    [{ passwords: { alice: 'pw!' }, who: 'kept' }],
    [{ passwords: [98765, 98765], who: 'kept' }],
    [{ body: JSON.stringify({ passwords: ['pw!'], credentials: [{ value: 'pw!' }], a: 'kept' }) }],
  ])('finds a credential held in an object, a list or packed JSON: %j', (value) => {
    const { text } = redactRequestBody(JSON.stringify(value), 'application/json');
    expect(text).not.toMatch(/pw!|98765/);
    expect(text).toContain('kept');
    expect(() => JSON.parse(text)).not.toThrow();
    expect(redactRequestBody(text, 'application/json').text).toBe(text);
  });

  it('leaves JSON that was not URL-encoded as it was written', () => {
    const { text } = redactRequestBody('q={"password":"x","phone":"+4512&1"}', 'text/plain');
    expect(text).toBe('q={"password":"{{password}}","phone":"+4512&1"}');
  });

  it('is not put out of step by quotes, colons and separators inside strings', () => {
    const body = '{"a":[17,":"],"password":"pw!","b":[["&",{"password":"x{=&"}]]}';
    const safe = '{"a":[17,":"],"password":"{{password}}","b":[["&",{"password":"{{password}}"}]]}';
    expect(redactRequestBody(body, 'application/json').text).toBe(safe);
    expect(redactRequestBody(`q=${body}&n=1`, 'text/plain').text).toBe(`q=${safe}&n=1`);
    // Cut short in the middle of the value.
    expect(redactRequestBody('{"password":"pw!', 'application/json').text).not.toContain('pw!');
  });

  it('handles a string value of many megabytes', () => {
    const image = 'A'.repeat(20_000_000);
    const { text } = redactRequestBody(`{"image":"${image}","password":"pw!"}`, 'application/json');
    expect(text?.endsWith('","password":"{{password}}"}')).toBe(true);
  });

  it('handles a long hostile body in linear time', () => {
    const started = performance.now();
    for (const unit of [
      '"a":"',
      '"a":["',
      '"a":{',
      '\\"',
      'password: \\"',
      '--b\r\nname="',
      'a://b',
      '"',
      'a_',
    ]) {
      redactRequestBody(unit.repeat(40_000), 'application/json');
      redactRequestBody(`--b\r\n${unit.repeat(40_000)}`, 'multipart/form-data');
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
