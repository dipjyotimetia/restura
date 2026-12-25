import { describe, expect, it } from 'vitest';
import { isCleartextSocketUrl } from '../browserSocketPolicy';

describe('isCleartextSocketUrl', () => {
  it.each([
    ['ws://chat.example.com', true],
    ['http://192.168.1.4:3000', true],
    ['ws://localhost.example.com', true],
    ['ws://127.example.com', true],
    ['ws://not a url', true],
    ['wss://chat.example.com', false],
    ['ws://localhost:8080/x', false],
    ['ws://app.localhost', false],
    ['ws://127.0.0.1:9000', false],
    ['http://[::1]:3000', false],
  ])('%s: %s', (url, readable) => {
    expect(isCleartextSocketUrl(url)).toBe(readable);
  });
});
