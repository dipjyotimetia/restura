import { describe, expect, it } from 'vitest';
import { callFailureText, sanitizeErrorMessage } from '../handlers/grpc-response-utils';

describe('callFailureText', () => {
  it("keeps the server's status message whole", () => {
    const text = `No courier at this address: see /srv/a.js [internal:7] ${'x'.repeat(600)}`;
    expect(callFailureText(text)).toBe(text);
  });
});

describe('sanitizeErrorMessage', () => {
  it('drops stack lines and file paths, but not a sentence with "at" in it', () => {
    expect(sanitizeErrorMessage('Not found at that port\n    at run (/a/b.js:1:2)')).toBe(
      'Not found at that port'
    );
    expect(sanitizeErrorMessage('Cannot read /a/b.proto [internal:3]')).toBe('Cannot read [file] ');
    expect(sanitizeErrorMessage('x'.repeat(600))).toHaveLength(503);
    expect(sanitizeErrorMessage(undefined)).toBe('Unknown error');
  });

  it("drops Node's command-line advice from a certificate error", () => {
    const advice =
      '; if the root CA is installed locally, try running Node.js with --use-system-ca';
    expect(sanitizeErrorMessage(`self-signed certificate${advice}`)).toBe(
      'self-signed certificate'
    );
    expect(sanitizeErrorMessage(`unable to verify the first certificate${advice}`)).toBe(
      'unable to verify the first certificate'
    );
  });
});
