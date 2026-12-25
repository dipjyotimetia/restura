import type { Collection } from '@shared/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => true,
}));
const convert = vi.hoisted(() =>
  vi.fn(async (collection: Collection, _onRefused?: (count: number) => void) => ({
    ...collection,
    description: 'converted',
  }))
);
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/shared/secretRef-migrations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/secretRef-migrations')>()),
  convertCollectionSecretsToHandles: convert,
}));

import ImportDialog from '../ImportDialog';

const harCapture = JSON.stringify({
  log: {
    version: '1.2',
    entries: [
      {
        startedDateTime: '2026-08-02T00:00:00.000Z',
        time: 1,
        request: {
          method: 'GET',
          url: 'https://api.example.com/users',
          httpVersion: 'HTTP/1.1',
          headers: [],
          queryString: [],
          cookies: [],
          headersSize: -1,
          bodySize: 0,
        },
        response: {
          status: 200,
          statusText: 'OK',
          httpVersion: 'HTTP/1.1',
          headers: [],
          cookies: [],
          content: { size: 0, mimeType: 'application/json' },
          redirectURL: '',
          headersSize: -1,
          bodySize: 0,
        },
        cache: {},
        timings: { send: 0, wait: 1, receive: 0 },
      },
    ],
  },
});

describe('ImportDialog HAR import with keychain storage', () => {
  beforeEach(() => {
    convert.mockClear();
    useCollectionStore.setState({ collections: [] });
  });

  async function importHar(storeInKeychain: boolean) {
    const user = userEvent.setup();
    render(<ImportDialog open onOpenChange={vi.fn()} />);
    if (storeInKeychain) await user.click(screen.getByRole('checkbox', { name: /OS keychain/i }));
    await user.click(screen.getByRole('button', { name: /^HAR/ }));
    fireEvent.change(document.querySelector('#file-upload-har') as Element, {
      target: { files: [{ name: 'capture.har', text: async () => harCapture }] },
    });
    await user.click(await screen.findByRole('button', { name: /import selected requests/i }));
    await waitFor(() => expect(useCollectionStore.getState().collections).toHaveLength(1));
    return useCollectionStore.getState().collections[0];
  }

  it('stores the secrets in the keychain when that is ticked', async () => {
    expect((await importHar(true))?.description).toBe('converted');
  });

  it('says how many secrets the keychain did not take', async () => {
    convert.mockImplementationOnce(async (collection, onRefused) => {
      onRefused?.(1351);
      return { ...collection, description: 'converted' };
    });
    await importHar(true);
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringMatching(/was imported$/),
      expect.objectContaining({ description: expect.stringMatching(/^1351 secrets could not/) })
    );
  });

  it('leaves the collection as it is otherwise', async () => {
    await importHar(false);
    expect(convert).not.toHaveBeenCalled();
  });
});
