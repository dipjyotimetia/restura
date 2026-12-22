import { describe, expect, it } from 'vitest';
import { isProxyBypassed } from './proxy-bypass';

describe('isProxyBypassed', () => {
  it.each([
    ['api.example.com', ['api.example.com'], true],
    ['API.Example.com', ['api.example.COM'], true],
    ['a.example.com', ['*.example.com'], true],
    ['example.com', ['*.example.com'], true],
    ['badexample.com', ['*.example.com'], false],
    ['api1.example.com', ['api*.example.com'], true],
    ['apiXexampleYcom', ['api.example.com'], false],
    ['[::1]', ['::1'], true],
    ['[::1]', ['[::1]'], true],
    ['::1', ['[::1]'], true],
    ['[::1]', ['::2'], false],
    ['host', ['', '  '], false],
    ['192.168.1.1', ['192.168.*'], true],
    ['10.20.30.40', ['10.0.0.0/8'], true],
    ['172.32.0.1', ['172.16.0.0/12'], false],
    ['1.2.3.4', ['0.0.0.0/0'], true],
    ['10.0.0.300', ['10.0.0.0/8'], false],
    ['10.host.test', ['10.0.0.0/8'], false],
  ])('%s against %j → %s', (host, list, expected) => {
    expect(isProxyBypassed(host, list)).toBe(expected);
  });
});
