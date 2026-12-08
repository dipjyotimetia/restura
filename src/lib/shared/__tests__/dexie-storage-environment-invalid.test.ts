import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

vi.unmock('@/lib/shared/dexie-storage');

// Environments rejected on rehydration are set aside in the encrypted table.
// Each distinct rejection must get its own row: a fixed key let a later
// rejection overwrite (and lose) the earlier backup. Identical rejects are
// content-addressed, so they are written once.
describe('environment store: rejected environments', () => {
  it('keeps every set-aside batch instead of overwriting the previous one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = await import('../database');
    const seed = (bad: unknown) =>
      db.environments.put({
        id: 'environment-storage',
        name: 'environment-storage',
        updatedAt: 1,
        encryptedData: JSON.stringify({
          state: { environments: [bad], activeEnvironmentId: null },
          version: 3,
        }),
      } as never);
    const invalidRows = async () =>
      ((await db.environments.toCollection().primaryKeys()) as string[]).filter((k) =>
        k.startsWith('environment-storage__invalid')
      );

    await seed({ id: 'bad-1' });
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    await vi.waitFor(() => expect(useEnvironmentStore.persist.hasHydrated()).toBe(true));
    await vi.waitFor(async () => expect(await invalidRows()).toHaveLength(1));

    await seed({ id: 'bad-2' });
    await useEnvironmentStore.persist.rehydrate();
    await vi.waitFor(async () => expect(await invalidRows()).toHaveLength(2));

    // The same rejects seen again (the live row still holds them until its next
    // write) are not set aside a second time.
    await useEnvironmentStore.persist.rehydrate();
    await new Promise((res) => setTimeout(res, 20));
    expect(await invalidRows()).toHaveLength(2);
  });
});
