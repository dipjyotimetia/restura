import { describe, expect, it } from 'vitest';
import { sanitizeErrorMessage } from '../handlers/grpc-response-utils';

describe('sanitizeErrorMessage', () => {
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
