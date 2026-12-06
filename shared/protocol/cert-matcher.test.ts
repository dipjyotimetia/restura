import { describe, expect, it } from 'vitest';
import { selectCertForUrl } from './cert-matcher';

const entries = [
  { id: 'tls', host: 'api.example.com', port: 443 },
  { id: 'plain', host: 'api.example.com', port: 80 },
];

describe('selectCertForUrl default ports', () => {
  it('defaults https / grpcs / wss to 443', () => {
    expect(selectCertForUrl('https://api.example.com/x', entries)?.id).toMatchInlineSnapshot(
      `"tls"`
    );
    expect(selectCertForUrl('grpcs://api.example.com', entries)?.id).toMatchInlineSnapshot(`"tls"`);
    expect(selectCertForUrl('wss://api.example.com/socket', entries)?.id).toMatchInlineSnapshot(
      `"tls"`
    );
  });

  it('defaults http / ws to 80', () => {
    expect(selectCertForUrl('http://api.example.com/x', entries)?.id).toMatchInlineSnapshot(
      `"plain"`
    );
    expect(selectCertForUrl('ws://api.example.com/socket', entries)?.id).toMatchInlineSnapshot(
      `"plain"`
    );
  });

  it('honours an explicit port over the scheme default', () => {
    expect(selectCertForUrl('wss://api.example.com:80/', entries)?.id).toMatchInlineSnapshot(
      `"plain"`
    );
  });
});
