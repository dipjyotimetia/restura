import { afterEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { HttpRequest, RequestSettings } from '@/types';
import { generateRequestCode } from './requestCode';

const request: HttpRequest = {
  id: 'req-1',
  name: 'r',
  type: 'http',
  method: 'GET',
  url: 'https://{{host}}/x',
  headers: [{ id: 'h', key: 'X-Token', value: '{{token}}', enabled: true }],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

const variables = [
  { name: 'host', value: 'api.dev', source: 'base-environment' as const, secret: false },
  { name: 'token', value: 's3cret', source: 'base-environment' as const, secret: true },
];

afterEach(() => useCollectionStore.setState({ collections: [] }));

describe('generateRequestCode', () => {
  it('resolves variables and masks secrets unless asked not to', () => {
    const masked = generateRequestCode(request, 'curl', { variables, maskSecrets: true });
    expect(masked).toContain('https://api.dev/x');
    expect(masked).toContain('X-Token: {{token}}');
    expect(generateRequestCode(request, 'curl', { variables, maskSecrets: false })).toContain(
      'X-Token: s3cret'
    );
  });

  it('applies auth inherited from the collection', () => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'C',
          auth: { type: 'bearer', bearer: { token: 'tok' } },
          items: [{ id: 'req-1', name: 'r', type: 'request', request }],
        },
      ],
    });
    const out = generateRequestCode(request, 'curl', { variables, maskSecrets: false });
    expect(out).toContain('Authorization: Bearer tok');
  });

  describe('credentials typed straight into the request', () => {
    const typed: HttpRequest = {
      ...request,
      method: 'POST',
      url: 'https://user:hunter2@api.dev/x',
      headers: [
        { id: '1', key: 'X-Api-Key', value: 'typed-key', enabled: true },
        { id: '2', key: 'Authorization', value: 'Bearer typed-token', enabled: true },
        { id: '3', key: 'Accept', value: 'text/plain', enabled: true },
      ],
      params: [
        { id: '4', key: 'api_key', value: 'typed-param', enabled: true },
        { id: '5', key: 'page', value: '2', enabled: true },
      ],
      body: {
        type: 'json',
        raw: '{"password":"typed-pw","ref":{"secret":"{{token}}"},"id":12345678901234567890}',
      },
    };

    it('are masked by the console rules, everything else is kept as typed', () => {
      const out = generateRequestCode(typed, 'curl', { variables, maskSecrets: true });
      expect(out).not.toMatch(/typed-|hunter2/);
      expect(out).toContain('X-Api-Key: [REDACTED]');
      expect(out).toContain('Authorization: Bearer [REDACTED]');
      expect(out).toContain('Accept: text/plain');
      expect(out).toContain('page=2');
      expect(out).toContain('"password":"[REDACTED]","ref":{"secret":"{{token}}"}');
      expect(out).toContain('12345678901234567890');
    });

    it('are masked next to a variable in the same object, and the JSON stays JSON', () => {
      const raw = `{"auth":{"user":"{{user}}","password":"longpassword1","pin":1234},"keep":{"a":"b"}}`;
      const withVars = { ...typed, headers: [], params: [], body: { type: 'json' as const, raw } };
      const out = generateRequestCode(
        { ...withVars, url: 'https://ada:hunter2@{{where}}/x?token=typed-param&page=2' },
        'curl',
        { variables, maskSecrets: true }
      );
      expect(out).toContain(
        '{"auth":{"user":"{{user}}","password":"[REDACTED]","pin":"[REDACTED]"},"keep":{"a":"b"}}'
      );
      expect(out).not.toMatch(/hunter2|typed-param/);
      expect(out).toContain('{{where}}/x');
      const url = (typedUrl: string) =>
        generateRequestCode({ ...request, url: typedUrl }, 'curl', {
          variables,
          maskSecrets: true,
        });
      expect(url('https://{{user}}:hunter2@h.test')).not.toContain('hunter2');
      expect(url('{{scheme}}://ada:hunter2@h.test')).not.toContain('hunter2');
      expect(out).toContain('page=2');
    });

    it('are masked in form bodies too', () => {
      const body = { type: 'x-www-form-urlencoded' as const, raw: 'user=ada&password=typed-pw' };
      const form = { ...typed, headers: [], params: [], body };
      const out = generateRequestCode(form, 'python', { variables, maskSecrets: true });
      expect(out).not.toContain('typed-pw');
      expect(out).toContain('user=ada');
    });

    it('are written out when masking is off', () => {
      const out = generateRequestCode(typed, 'curl', { variables, maskSecrets: false });
      for (const value of ['typed-key', 'typed-token', 'typed-param', 'typed-pw']) {
        expect(out).toContain(value);
      }
    });
  });

  it('masks the proxy password in every language when maskSecrets is on', () => {
    const settings: RequestSettings = {
      timeout: 0,
      followRedirects: true,
      maxRedirects: 5,
      verifySsl: true,
      proxy: {
        enabled: true,
        type: 'http',
        host: 'proxy.local',
        port: 8080,
        auth: { username: 'u', password: 'p' },
      },
    };
    for (const language of ['curl', 'python', 'nodejs'] as const) {
      const out = generateRequestCode(request, language, {
        variables,
        maskSecrets: true,
        settings,
      });
      expect(out).not.toContain(':p@');
      expect(out).not.toContain('"p"');
      expect(out).toContain('<proxy-password>');
    }
  });

  it('notes multipart bodies for languages without form-data support', () => {
    const form: HttpRequest = {
      ...request,
      body: {
        type: 'form-data',
        formData: [{ id: '1', key: 'a', value: 'b', enabled: true, type: 'text' }],
      },
    };
    expect(generateRequestCode(form, 'go', { variables, maskSecrets: true })).toMatch(
      /^\/\/ Note: The multipart form-data body/
    );
    expect(generateRequestCode(form, 'curl', { variables, maskSecrets: true })).not.toContain(
      'Note:'
    );
  });
});
