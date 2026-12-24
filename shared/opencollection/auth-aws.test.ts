import { describe, expect, it } from 'vitest';
import { SECRET_FIELDS_BY_AUTH_BLOCK } from '../secrets/auth-fields';
import type { AuthConfig } from '../types';
import { authFromInternal } from './auth-from-internal';
import { authToInternal } from './to-internal';

describe('AWS Signature in OpenCollection', () => {
  const aws = { accessKey: 'AK', secretKey: 'SK', region: 'r', service: 's' };

  it('keeps the session token of temporary credentials, and writes none without one', () => {
    const auth: AuthConfig = {
      type: 'aws-signature',
      awsSignature: { ...aws, sessionToken: '{{token}}' },
    };
    const written = authFromInternal(auth);
    expect(written).toMatchObject({ type: 'awsv4', sessionToken: '{{token}}' });
    expect(authToInternal(written)).toEqual(auth);
    expect(authFromInternal({ type: 'aws-signature', awsSignature: aws })).not.toHaveProperty(
      'sessionToken'
    );
  });

  it('treats it as a secret in every redactor', () => {
    expect(SECRET_FIELDS_BY_AUTH_BLOCK.awsSignature).toContain('sessionToken');
  });
});
