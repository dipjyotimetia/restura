import { isPrivateAddress, validateURL } from '@shared/protocol/url-validation';
import { describe, expect, it } from 'vitest';

describe('validateURL private-IPv4 literal handling (P-11)', () => {
  it.each([
    'http://10.0.0.1/',
    'http://10.255.255.255/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/',
    'http://169.254.1.1/',
    'http://100.64.0.1/',
    'http://0.0.0.0/',
    'http://127.0.0.1/',
    'http://2130706433/', // decimal 127.0.0.1
    'http://0x7f.1/', // hex shorthand
    'http://0177.0.0.1/', // octal
    'http://167772161/', // decimal 10.0.0.1
    'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:a00:1]/',
    'http://metadata.google.internal/',
    'http://instance-data/',
    'http://100.100.100.200/',
  ])('still blocks %s', (url) => {
    expect(validateURL(url).valid).toBe(false);
  });

  it('keeps cloud metadata blocked even with allowPrivateIPs', () => {
    expect(validateURL('http://169.254.169.254/', { allowPrivateIPs: true }).valid).toBe(false);
    expect(validateURL('http://metadata.google.internal/', { allowPrivateIPs: true }).valid).toBe(
      false
    );
  });

  it.each([
    'https://10.api.example.com/',
    'https://127.example.com/',
    'https://192.168.example.com/',
    'https://172.16.example.org/',
    'https://0.example.com/',
  ])('does not refuse the public DNS name %s', (url) => {
    expect(validateURL(url).valid).toBe(true);
  });

  it('isPrivateAddress only matches dotted-quad literals for the IPv4 ranges', () => {
    expect(isPrivateAddress('10.api.example.com')).toBe(false);
    expect(isPrivateAddress('10.1.2.3')).toBe(true);
    expect(isPrivateAddress('::ffff:10.1.2.3')).toBe(true);
  });
});
