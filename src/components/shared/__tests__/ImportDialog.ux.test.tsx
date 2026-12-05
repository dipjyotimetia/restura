import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import ImportDialog from '../ImportDialog';

const openApiFile = {
  name: 'petstore.json',
  text: async () =>
    JSON.stringify({ openapi: '3.0.0', info: { title: 'Pets', version: '1' }, paths: {} }),
};

describe('ImportDialog UX', () => {
  beforeEach(() => {
    useCollectionStore.setState({ collections: [] });
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps an import error on screen until it is dismissed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<ImportDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(document.querySelector('#file-upload-postman')!, {
      target: { files: [{ name: 'broken.json', text: async () => 'not json {' }] },
    });
    expect(await screen.findByText('Import failed')).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText('Import failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(screen.queryByText('Import failed')).toBeNull();
  });

  it('offers to switch format when a picked file does not match the selected card', async () => {
    const user = userEvent.setup();
    render(<ImportDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(document.querySelector('#file-upload-postman')!, {
      target: { files: [openApiFile] },
    });
    expect(
      await screen.findByText('This looks like an OpenAPI file. Import it as OpenAPI?')
    ).toBeInTheDocument();
    expect(screen.queryByText('Import failed')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Import as OpenAPI' }));
    expect(await screen.findByText('Detected format: OpenAPI')).toBeInTheDocument();
    expect(screen.queryByText(/This looks like/)).toBeNull();
  });

  it('drops a stale format prompt and error when the dialog is closed and reopened', async () => {
    const { rerender } = render(<ImportDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(document.querySelector('#file-upload-postman')!, {
      target: { files: [openApiFile] },
    });
    expect(await screen.findByText(/This looks like an OpenAPI file/)).toBeInTheDocument();

    rerender(<ImportDialog open={false} onOpenChange={vi.fn()} />);
    rerender(<ImportDialog open onOpenChange={vi.fn()} />);
    expect(screen.queryByText(/This looks like/)).toBeNull();

    fireEvent.change(document.querySelector('#file-upload-postman')!, {
      target: { files: [{ name: 'broken.json', text: async () => 'not json {' }] },
    });
    expect(await screen.findByText('Import failed')).toBeInTheDocument();
    rerender(<ImportDialog open={false} onOpenChange={vi.fn()} />);
    rerender(<ImportDialog open onOpenChange={vi.fn()} />);
    expect(screen.queryByText('Import failed')).toBeNull();
  });
});
