import { COLLECTION_SYNC_FLAG } from '@shared/feature-flags-types';
import { describe, expect, it } from 'vitest';
import { featureFlags } from '../handlers/feature-flags';

describe('GET /api/feature-flags', () => {
  it('serves the collection sync kill switch, armed on (ADR 0047)', async () => {
    let body: unknown;
    const c = {
      header: () => {},
      json: (value: unknown) => {
        body = value;
        return new Response();
      },
    };
    await featureFlags(c as never);
    expect((body as { flags: Record<string, boolean> }).flags[COLLECTION_SYNC_FLAG]).toBe(true);
    expect(COLLECTION_SYNC_FLAG).toMatchInlineSnapshot(`"collections.sync"`);
  });
});
