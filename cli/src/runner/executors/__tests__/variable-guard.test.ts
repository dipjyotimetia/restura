import { describe, expect, it } from 'vitest';
import { unavailableVariableRefusal } from '../variable-guard';

const names = { secretVariableNames: ['token'], privateVariableNames: ['priv'] };

function http(overrides: Record<string, unknown>) {
  return {
    ...names,
    request: {
      id: 'r',
      name: 'r',
      type: 'http',
      method: 'GET',
      url: 'https://api.example.com/x',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      ...overrides,
    },
  };
}

describe('unavailableVariableRefusal scans only what is sent', () => {
  it('ignores disabled rows, descriptions, scripts and inactive auth configs', () => {
    const item = http({
      headers: [
        { id: 'h', key: 'Authorization', value: 'Bearer {{token}}', enabled: false },
        { id: 'h2', key: 'X-Ok', value: 'v', enabled: true, description: 'uses {{priv}}' },
      ],
      params: [{ id: 'p', key: 'k', value: '{{priv}}', enabled: false }],
      description: 'Set {{token}} first',
      preRequestScript: "pm.variables.get('{{token}}')",
      testScript: '// {{priv}}',
      auth: { type: 'none', bearer: { token: '{{token}}' } },
    });
    expect(unavailableVariableRefusal(item, {})).toBeUndefined();
  });

  it('still refuses an enabled row, the url, the body and the active auth', () => {
    const cases = [
      http({ headers: [{ id: 'h', key: 'A', value: 'Bearer {{token}}', enabled: true }] }),
      http({ url: 'https://api.example.com/{{priv}}' }),
      http({ body: { type: 'json', raw: '{"t":"{{token}}"}' } }),
      http({ auth: { type: 'bearer', bearer: { token: '{{token}}' } } }),
      http({ auth: { type: 'api-key', apiKey: { key: 'k', value: '{{token}}', in: 'header' } } }),
    ];
    expect(cases.map((c) => unavailableVariableRefusal(c, {}))).toMatchInlineSnapshot(`
      [
        "not sent: secret variable "token" has no value; provide it with --env, --env-var or --data, or set it in an earlier script.",
        "Private variable "priv" is unavailable in the CLI; provide it with --env.",
        "not sent: secret variable "token" has no value; provide it with --env, --env-var or --data, or set it in an earlier script.",
        "not sent: secret variable "token" has no value; provide it with --env, --env-var or --data, or set it in an earlier script.",
        "not sent: secret variable "token" has no value; provide it with --env, --env-var or --data, or set it in an earlier script.",
      ]
    `);
  });
});
