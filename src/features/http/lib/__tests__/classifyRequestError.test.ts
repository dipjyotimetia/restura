import { describe, expect, it } from 'vitest';
import { classifyRequestError } from '../classifyRequestError';

const fail = (body: string, statusText = 'Error', status = 0) => ({ status, statusText, body });

describe('classifyRequestError', () => {
  it('ignores real upstream responses, including upstream 4xx/5xx', () => {
    expect(classifyRequestError(fail('nope', 'Forbidden', 403), false)).toBeNull();
    expect(classifyRequestError(fail('boom', 'Internal Server Error', 500), true)).toBeNull();
  });

  // As the desktop app (BoringSSL) reports them.
  it.each([
    ['INCORRECT_PASSWORD', 'Wrong or missing certificate passphrase'],
    [
      'error:1e000065:Cipher functions:OPENSSL_internal:BAD_DECRYPT',
      'Wrong or missing certificate passphrase',
    ],
    ['error:0900006e:PEM routines:OPENSSL_internal:NO_START_LINE', 'Certificate can’t be read'],
    ['BAD_PKCS12_DATA', 'Certificate can’t be read'],
    [
      'error:0b000074:X.509 certificate routines:OPENSSL_internal:KEY_VALUES_MISMATCH',
      'Certificate and key don’t belong together',
    ],
    ['error:100000b1:SSL routines:OPENSSL_internal:NO_CIPHER_MATCH', 'Unknown cipher suites'],
    [
      '5210:error:1000042e:SSL routines:OPENSSL_internal:TLSV1_ALERT_PROTOCOL_VERSION:../../ssl/tls_record.cc:491:SSL alert number 70',
      'No common TLS version',
    ],
    [
      '5210:error:10000410:SSL routines:OPENSSL_internal:SSLV3_ALERT_HANDSHAKE_FAILURE:../../ssl/tls_record.cc:491:SSL alert number 40',
      'TLS handshake refused',
    ],
    [
      '5210:error:1000045c:SSL routines:OPENSSL_internal:TLSV1_ALERT_CERTIFICATE_REQUIRED:../../ssl/tls_record.cc:491:SSL alert number 116',
      'The server wants a client certificate',
    ],
    [
      '5210:error:100000f7:SSL routines:OPENSSL_internal:WRONG_VERSION_NUMBER:../../ssl/tls_record.cc:127:',
      'The server isn’t using HTTPS here',
    ],
    ['Header name "my header" is not valid: it can\'t contain spaces', 'Invalid header name'],
  ])('explains %s', (body, title) => {
    const info = classifyRequestError(fail(body), true);
    expect(info?.title).toBe(title);
    expect(info?.hint).toBeTruthy();
    expect(info?.raw).toBe(body);
  });

  it('names a proxy that cannot be reached instead of blaming the server', () => {
    const body = 'Could not reach the proxy 127.0.0.1:9: connect ECONNREFUSED 127.0.0.1:9';
    const info = classifyRequestError(fail(body), true);
    expect(info?.title).toBe('Couldn’t reach the proxy');
    expect(info?.hint).toContain('the proxy 127.0.0.1:9.');
  });

  it('treats a proxy-generated HTTP status as a transport failure', () => {
    const info = classifyRequestError(
      fail('Request timeout after 30000ms', 'Proxy Error', 504),
      false
    );
    expect(info?.title).toBe('Request timed out');
  });

  describe('private / internal addresses', () => {
    const rendererMsg = 'Private/internal IP addresses are not allowed: 10.0.0.5';
    const backendMsg = `Invalid URL: ${rendererMsg}`;

    it('web: never points at the Settings toggle (the Worker policy is an env var)', () => {
      const info = classifyRequestError(fail(backendMsg, 'Proxy Error', 400), false);
      expect(info?.title).toBe('Private or internal address blocked');
      expect(info?.hint).toMatch(/desktop app|ALLOW_PRIVATE_IPS/);
      expect(info?.hint).not.toMatch(/Settings/);
    });

    it('desktop: renderer-validator block points at the Settings toggle', () => {
      const info = classifyRequestError(fail(rendererMsg), true);
      expect(info?.hint).toMatch(/Settings → Security/);
    });

    it('desktop: a main-process block does not promise the toggle fixes it', () => {
      const info = classifyRequestError(fail(backendMsg, 'Proxy Error', 400), true);
      expect(info?.hint).not.toMatch(/Settings/);
    });
  });

  it.each([
    ['Cloud metadata endpoint is blocked: 169.254.169.254', 'Cloud metadata endpoint blocked'],
    ['Localhost URLs are not allowed', 'Local or reserved host blocked'],
    [
      'Hostname "metadata.google.internal" is blocked for security reasons',
      'Reserved host blocked',
    ],
    ['Hostname "app.localhost" is blocked for security reasons', 'Local or reserved host blocked'],
    [
      'TLS cipher / protocol controls are desktop-only — open this request in the Restura desktop app.',
      'Needs the desktop app',
    ],
    ['Connection timeout after 10000ms', 'Request timed out'],
    [
      'DNS lookup failed for nope.invalid: getaddrinfo ENOTFOUND nope.invalid',
      'Couldn’t resolve the host',
    ],
    ['Response too large (max 50MB)', 'Response too large'],
  ])('classifies %s', (body, title) => {
    expect(classifyRequestError(fail(body), true)?.title).toBe(title);
  });

  it('a host blocked on every platform never points web users at the desktop app', () => {
    for (const body of [
      'Hostname "169.254.169.254" is blocked for security reasons',
      'Hostname "kubernetes.default.svc" is blocked for security reasons',
      'Cloud metadata endpoint is blocked: 169.254.169.254',
    ]) {
      for (const desktop of [false, true]) {
        const info = classifyRequestError(fail(body), desktop);
        expect(info?.title).not.toBe('Local or reserved host blocked');
        expect(info?.hint ?? '').not.toMatch(/desktop app/);
      }
    }
  });

  it.each([
    'Request failed: Proxy response (407) !== 200 when HTTP Tunneling',
    'Request failed: Proxy Authentication Required (407)',
    'Proxy authentication required (407) (it accepts NTLM). Check the username and password',
    'Kerberos sign-in to the proxy p.corp failed: No credentials were supplied',
    'The proxy closed the connection during the NTLM sign-in, which has to finish on one connection',
    'Proxy request failed: Proxy CONNECT failed: HTTP/1.1 407 Proxy Authentication Required',
    'Request failed: SOCKS5 authentication failed',
  ])('asks for the proxy sign-in on %j', (body) => {
    const desktop = classifyRequestError(fail(body), true);
    expect(desktop?.title).toBe('Proxy sign-in required');
    expect(desktop?.hint).toMatch(/NTLM or Kerberos.*Settings → Proxy/);
    expect(classifyRequestError(fail(body), false)?.hint).toMatch(/HTTPS_PROXY/);
  });

  it.each([
    'Request failed: Proxy response (403) !== 200 when HTTP Tunneling',
    'Proxy refused the connection (HTTP 502 to CONNECT)',
    'SOCKS5 connection failed (code 2)',
  ])('names the proxy, not the server, on %j', (body) => {
    expect(classifyRequestError(fail(body), true)?.title).toBe('The proxy refused the connection');
  });

  it('localhost hint is web-only', () => {
    expect(classifyRequestError(fail('Localhost URLs are not allowed'), false)?.hint).toMatch(
      /desktop app/
    );
    expect(classifyRequestError(fail('Localhost URLs are not allowed'), true)?.hint).toMatch(
      /Allow localhost.*Settings/
    );
    expect(
      classifyRequestError(fail('Hostname "app.localhost" is blocked for security reasons'), true)
        ?.hint
    ).toBeUndefined();
  });

  it('gives actionable hints for metadata, oversized and unknown failures', () => {
    expect(
      classifyRequestError(fail('Cloud metadata endpoint is blocked: 169.254.169.254'), false)?.hint
    ).toMatch(/blocked on every platform/);
  });

  it('says how to get past the size limit, per platform', () => {
    const at = (max: string, desktop: boolean) =>
      classifyRequestError(fail(`Response too large${max}`), desktop);
    expect(at(' (max 10MB)', false)).toMatchObject({
      hint: expect.stringMatching(/^Reading stops at 10 MB\. Request a smaller page.*desktop app/),
    });
    expect(at(' (max 10MB)', false)).not.toHaveProperty('tooLarge');
    expect(at(' (max 50MB; the server announced 62.3MB)', true)).toMatchObject({
      tooLarge: true,
      hint: 'Reading stops at 50 MB. Raise “Response size limit” in Settings → Requests to read up to 200 MB.',
    });
    expect(at(' (max 200MB)', true)?.hint).toBe('Reading stops at 200 MB.');
    expect(at('', true)?.hint).toMatch(/^It is over the size limit\. Raise/);
  });

  it('names a download that was not saved', () => {
    expect(classifyRequestError(fail('Download not saved: the disk is full.'), true)).toMatchObject(
      { title: 'Download not saved', hint: 'No partial file was kept.' }
    );
  });

  it('only reports an unreachable proxy on web', () => {
    expect(classifyRequestError(fail('Network Error'), false)?.title).toBe(
      'Couldn’t reach the Restura proxy'
    );
    expect(classifyRequestError(fail('Network Error'), true)?.title).toBe('Request failed');
  });

  it.each([
    'Proxy request failed: internal error; reference = hits80t4614prldqq1qkusdf',
    'Proxy request failed: Network connection lost.',
    'Proxy request failed: Fetch API cannot load: http://{{missinghost}}/x',
  ])('leaves opaque web-proxy failure %j generic (no guessed cause)', (body) => {
    expect(classifyRequestError(fail(body), false)).toEqual({
      title: 'Request failed',
      raw: body,
    });
  });

  it('names an unset variable and a lookup failure from the Worker runtime', () => {
    expect(classifyRequestError(fail('Unresolved variable {{host}} in the URL.'), false)).toEqual({
      title: 'Variable not set',
      raw: 'Unresolved variable {{host}} in the URL.',
    });
    const lookup =
      'Proxy request failed: failed to lookup address information: Name or service not known';
    expect(classifyRequestError(fail(lookup), false)?.title).toBe('Couldn’t resolve the host');
  });

  it('falls back to the raw message without inventing advice', () => {
    const info = classifyRequestError(fail('something unforeseen'), false);
    expect(info).toEqual({
      title: 'Request failed',
      raw: 'something unforeseen',
    });
  });

  describe('connection failures (messages captured from undici and the hosted proxy)', () => {
    it('connection refused', () => {
      const info = classifyRequestError(
        fail('Request failed: connect ECONNREFUSED 127.0.0.1:9'),
        true
      );
      expect(info?.title).toBe('Connection refused');
    });

    it('connection reset / closed early', () => {
      expect(classifyRequestError(fail('Request failed: other side closed'), true)?.title).toBe(
        'Connection closed by the server'
      );
      expect(classifyRequestError(fail('read ECONNRESET'), true)?.title).toBe(
        'Connection closed by the server'
      );
    });

    it('untrusted TLS certificates, with platform-specific advice', () => {
      const msg =
        'Request failed: self-signed certificate; if the root CA is installed locally, try running Node.js with --use-system-ca';
      const desktop = classifyRequestError(fail(msg), true);
      expect(desktop?.title).toBe('TLS certificate not trusted');
      expect(desktop?.hint).toMatch(/Settings → Certificates/);
      expect(classifyRequestError(fail(msg), false)?.hint).toMatch(/desktop app/);
      expect(
        classifyRequestError(fail('Request failed: certificate has expired'), true)?.title
      ).toBe('TLS certificate not trusted');
    });
  });

  it.each([
    'Could not load the proxy PAC file from wpad.corp: HTTP 404',
    'The proxy rules gave no usable answer for a.test',
  ])('explains that no proxy could be chosen: %s', (message) => {
    const info = classifyRequestError(fail(message, 'Error', 0), true);
    expect(info?.title).toBe('Couldn’t work out which proxy to use');
  });

  it.each([
    ['Request failed: certificate has expired', 'The server’s certificate has expired'],
    [
      "Request failed: Hostname/IP does not match certificate's altnames: Host: a.dev. is not in the cert's altnames: DNS:b.dev",
      'The certificate is for another host',
    ],
    ['Request failed: certificate is not yet valid', 'The server’s certificate is not valid yet'],
  ])('does not send people to the CA settings for %s', (body, title) => {
    const info = classifyRequestError(fail(body), true);
    expect(info?.title).toBe(title);
    expect(info?.hint).not.toMatch(/Settings → Certificates/);
    // The web app has no SSL verification switch to offer.
    expect(classifyRequestError(fail(body), false)?.hint).not.toMatch(/SSL verification/);
  });

  it.each([
    ['other side closed', 'Response cut off'],
    ['incorrect header check', 'Response could not be decompressed'],
    ['unexpected end of file', 'Response could not be decompressed'],
  ])('tells a body that failed (%s) from a server that did not answer', (reason, title) => {
    const body = `The server answered 200, but its body could not be read: ${reason}`;
    expect(classifyRequestError(fail(body), true)).toMatchObject({ title, raw: body });
  });

  it.each([
    ['Headers Overflow Error', 'Response headers too large'],
    ['bad upgrade', 'The server switched protocols'],
    ['Response does not match the HTTP/1.1 protocol (Expected HTTP/)', 'Not an HTTP answer'],
  ])('explains undici’s "%s"', (reason, title) => {
    expect(classifyRequestError(fail(`Request failed: ${reason}`), true)?.title).toBe(title);
  });
});
