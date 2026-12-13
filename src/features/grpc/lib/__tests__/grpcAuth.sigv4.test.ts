import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '@/types';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

import { unsupportedAuthMessage } from '@/features/auth/lib/unsupportedAuthMessage';
import {
  buildAuthMetadata,
  describeGrpcAuthMetadata,
  grpcMainSideAuth,
  grpcUnsupportedAuthMessage,
} from '../grpcAuth';

const AWS: AuthConfig = {
  type: 'aws-signature',
  awsSignature: { accessKey: 'AK', secretKey: 'SK', region: 'us-west-2', service: 'svc' },
};

/** #1098 — gRPC AWS SigV4: signed by desktop main, refused on the web. */
describe('gRPC AWS SigV4 auth in the renderer', () => {
  beforeEach(() => {
    platform.electron = false;
  });

  it('desktop: allowed, threaded to main for signing, never built in the renderer', () => {
    platform.electron = true;
    expect(grpcUnsupportedAuthMessage(AWS)).toBeNull();
    expect(unsupportedAuthMessage('grpc', AWS)).toBeNull();
    expect(grpcMainSideAuth(AWS)).toBe(AWS);
    expect(buildAuthMetadata(AWS)).toEqual({});
    expect(describeGrpcAuthMetadata(AWS)).toMatch(
      /AWS SigV4 \(unsigned payload\), signed for each call/
    );
  });

  it('desktop: AWS Signature with empty settings is refused, not sent unsigned', () => {
    platform.electron = true;
    const empty: AuthConfig = { type: 'aws-signature' };
    expect(grpcUnsupportedAuthMessage(empty)).toMatch(/settings are empty/);
    expect(describeGrpcAuthMetadata(empty)).toMatch(/settings are empty/);
  });

  it('web: refused with the reason, and not handed to any relay', () => {
    expect(grpcUnsupportedAuthMessage(AWS)).toMatch(/not supported for gRPC in the web app/);
    expect(unsupportedAuthMessage('grpc', AWS)).toMatch(/desktop app and the CLI sign it/);
    expect(grpcMainSideAuth(AWS)).toBeUndefined();
  });
});
