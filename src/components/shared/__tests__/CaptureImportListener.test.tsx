import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { ElectronAPI } from '../../../../electron/types/electron-api';
import { CaptureImportListener } from '../CaptureImportListener';

const disposeCaptureSubscription = vi.fn();
const capture = {
  onReceived: vi.fn((_listener: (doc: unknown) => void) => disposeCaptureSubscription),
};

vi.mock('@/lib/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/platform')>();
  return {
    ...actual,
    isElectron: () => true,
    getElectronAPI: () =>
      ({
        capture,
      }) as unknown as ElectronAPI,
  };
});

describe('CaptureImportListener', () => {
  it('disposes only its own capture subscription on unmount', () => {
    const { unmount } = render(<CaptureImportListener />);

    expect(capture.onReceived).toHaveBeenCalledOnce();
    unmount();

    expect(disposeCaptureSubscription).toHaveBeenCalledOnce();
  });

  it('tolerates a bridge that does not return a disposer', () => {
    capture.onReceived.mockReturnValueOnce(undefined as never);

    expect(() => render(<CaptureImportListener />)).not.toThrow();
  });

  it('asks about each arrival in turn', async () => {
    render(<CaptureImportListener />);
    const deliver = capture.onReceived.mock.lastCall?.[0];
    const doc = (count: number) => ({
      opencollection: '1.0.0',
      info: { name: `Capture ${count}` },
      items: Array.from({ length: count }, (_, i) => ({
        info: { type: 'http', name: `r${i}` },
        http: { method: 'GET', url: 'https://a.test' },
      })),
    });
    act(() => {
      deliver?.(doc(1));
      deliver?.(doc(2));
      deliver?.(doc(3));
    });

    expect(screen.getByText(/sent 1 request\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Import session' }));
    expect(await screen.findByText(/sent 2 requests/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Discard session' }));
    expect(await screen.findByText(/sent 3 requests/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Import session' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(useCollectionStore.getState().collections.map((c) => c.name)).toEqual([
      'Capture 1',
      'Capture 3',
    ]);
  });
});
