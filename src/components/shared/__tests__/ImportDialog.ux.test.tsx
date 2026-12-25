import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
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

  it('names the files a source takes, and forgets the error with the source', async () => {
    render(<ImportDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(document.querySelector('#file-upload-postman')!, {
      target: { files: [{ name: 'notes.json', text: async () => 'hello not json' }] },
    });
    expect(
      await screen.findByText(/This is not a Postman file \(\.json, \.yaml, \.yml, \.zip\)/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^cURL/ }));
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

  describe('only the last chosen file can be confirmed', () => {
    const collectionFile = (name: string) => ({
      name: `${name}.json`,
      text: async () =>
        JSON.stringify({
          info: { name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/' },
          item: [{ name: 'List', request: { method: 'GET', url: 'https://api.test/list' } }],
        }),
    });
    const pick = (file: { name: string; text: () => Promise<string> }) =>
      fireEvent.change(document.querySelector('#file-upload-postman')!, {
        target: { files: [file] },
      });
    const confirmButton = () => screen.queryByRole('button', { name: 'Confirm import' });

    it('drops the review when the next file cannot be read', async () => {
      render(<ImportDialog open onOpenChange={vi.fn()} />);
      pick(collectionFile('First'));
      expect(await screen.findByText('First')).toBeInTheDocument();
      pick({ name: 'broken.json', text: async () => 'not json {' });
      expect(await screen.findByText('Import failed')).toBeInTheDocument();
      expect(confirmButton()).toBeNull();
      expect(screen.queryByText('First')).toBeNull();
    });

    it('drops the review while it asks about the next file’s format', async () => {
      render(<ImportDialog open onOpenChange={vi.fn()} />);
      pick(collectionFile('First'));
      expect(await screen.findByText('First')).toBeInTheDocument();
      pick(openApiFile);
      expect(await screen.findByText(/This looks like an OpenAPI file/)).toBeInTheDocument();
      expect(confirmButton()).toBeNull();
    });

    it('drops the review when the dialog is closed', async () => {
      const { rerender } = render(<ImportDialog open onOpenChange={vi.fn()} />);
      pick(collectionFile('First'));
      expect(await screen.findByText('First')).toBeInTheDocument();
      rerender(<ImportDialog open={false} onOpenChange={vi.fn()} />);
      rerender(<ImportDialog open onOpenChange={vi.fn()} />);
      expect(confirmButton()).toBeNull();
    });
  });

  it('imports a dropped Postman globals file into Globals, after a review', async () => {
    const user = userEvent.setup();
    useGlobalsStore.getState().replace({ host: 'old.test', keep: 'me' });
    const file = {
      name: 'workspace.postman_globals.json',
      text: async () =>
        JSON.stringify({
          id: 'g',
          values: [
            { key: 'host', value: 'new.test', enabled: true },
            { key: 'retries', value: 3, enabled: true },
            { key: 'old', value: 'x', enabled: false },
            { key: 'token', value: 's3cret', type: 'secret', enabled: true },
          ],
          _postman_variable_scope: 'globals',
        }),
    } as unknown as File;
    render(<ImportDialog open onOpenChange={vi.fn()} droppedFile={file} />);
    expect(await screen.findByText('2 global variables')).toBeInTheDocument();
    expect(screen.getByText('Replaces the current value of: host')).toBeInTheDocument();
    expect(screen.getByText(/no off switch: old/)).toBeInTheDocument();
    expect(useGlobalsStore.getState().vars.host).toBe('old.test');

    await user.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(useGlobalsStore.getState().vars).toEqual({
      host: 'new.test',
      retries: '3',
      keep: 'me',
    });
    expect(useCollectionStore.getState().collections).toEqual([]);
    expect(useEnvironmentStore.getState().environments).toEqual([]);
    expect(screen.getByText('Imported "Globals" with 2 warnings')).toBeInTheDocument();
    useGlobalsStore.getState().clear();
  });
});
