import { describe, expect, it } from 'vitest';
import { CONSOLE_REDACTED } from '../console-sanitization';
import { maskFormText, maskText, maskUrl } from './maskCredentials';

const X = encodeURIComponent(CONSOLE_REDACTED);

describe('credentials in a code snippet', () => {
  it.each([
    ['flag&password=hunter2&a=1', `flag&password=${X}&a=1`],
    ['password={{pw}}&password=', 'password={{pw}}&password='],
  ])('masks the form %s', (form, masked) => {
    expect(maskFormText(form)).toBe(masked);
  });

  it.each([
    ['https://{{host}}/a', 'https://{{host}}/a'],
    ['https://{{host}}/a?token=abc&b=1#frag', `https://{{host}}/a?token=${X}&b=1#frag`],
    ['https://{{host}}/a#access_token=abc?x', `https://{{host}}/a#access_token=${X}`],
    ['https://me:pw@{{host}}/', `https://${CONSOLE_REDACTED}:${CONSOLE_REDACTED}@{{host}}/`],
    ['{{base}}://{{user}}:pw@h?q={{q}}', `{{base}}://{{user}}:${CONSOLE_REDACTED}@h?q={{q}}`],
    ['https://{{host}}?mail=a@b.test', 'https://{{host}}?mail=a@b.test'],
  ])('masks the URL %s', (url, masked) => {
    expect(maskUrl(url)).toBe(masked);
  });

  it('masks each typed value of a secret list that also holds a variable', () => {
    expect(maskText('{"password": ["{{a}}", "typed"], bad}')).toBe(
      `{"password": ["{{a}}", "${CONSOLE_REDACTED}"], bad}`
    );
  });
});
