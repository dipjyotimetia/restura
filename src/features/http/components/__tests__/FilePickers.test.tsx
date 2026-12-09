import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormDataItem } from '@/types';

const { toastError, reader } = vi.hoisted(() => ({
  toastError: vi.fn(),
  reader: { resolve: (_v: string) => {}, reject: (_e: Error) => {} },
}));

vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock('@/lib/shared/file-utils', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/file-utils')>()),
  readFileAsBase64: vi.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        reader.resolve = resolve;
        reader.reject = reject;
      })
  ),
}));

import BinaryBodyPicker from '../BinaryBodyPicker';
import FormDataEditor from '../FormDataEditor';

const row = (over: Partial<FormDataItem>): FormDataItem => ({
  id: 'a',
  key: 'k',
  value: '',
  enabled: true,
  type: 'file',
  ...over,
});

const bigFile = () => {
  const f = new File(['x'], 'big.bin');
  Object.defineProperty(f, 'size', { value: 26 * 1024 * 1024 });
  return f;
};

beforeEach(() => toastError.mockClear());

describe('FormDataEditor file picking', () => {
  it('applies the read result to the latest rows, not the rows at pick time', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<FormDataEditor items={[row({})]} onChange={onChange} />);
    const input = screen.getByLabelText('Choose file', { selector: 'input' });
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] },
    });
    // The user edits another field while the file is still being read.
    rerender(<FormDataEditor items={[row({ key: 'edited' })]} onChange={onChange} />);
    await act(async () => reader.resolve('AAEC'));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0]?.[0][0]).toMatchObject({ key: 'edited', value: 'AAEC' });
  });

  it('rejects oversized files with a toast', async () => {
    const onChange = vi.fn();
    render(<FormDataEditor items={[row({})]} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Choose file', { selector: 'input' }), {
      target: { files: [bigFile()] },
    });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('toasts instead of throwing when the read fails', async () => {
    const onChange = vi.fn();
    render(<FormDataEditor items={[row({})]} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Choose file', { selector: 'input' }), {
      target: { files: [new File(['x'], 'a.bin')] },
    });
    await act(async () => reader.reject(new Error('nope')));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('BinaryBodyPicker', () => {
  it('rejects oversized files and survives read failures', async () => {
    const onChange = vi.fn();
    render(<BinaryBodyPicker base64="" onChange={onChange} />);
    const input = screen.getByLabelText('Choose request body file');
    fireEvent.change(input, { target: { files: [bigFile()] } });
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.bin')] } });
    await act(async () => reader.reject(new Error('nope')));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('file picks finishing after the owner changed (tab switch)', () => {
  it('BinaryBodyPicker hands the bytes to the onFilePicked bound at pick time', async () => {
    const onChange = vi.fn();
    const pickedA = vi.fn();
    const pickedB = vi.fn();
    const { rerender } = render(
      <BinaryBodyPicker base64="" onChange={onChange} onFilePicked={pickedA} />
    );
    fireEvent.change(screen.getByLabelText('Choose request body file'), {
      target: { files: [new File(['x'], 'a.bin')] },
    });
    rerender(<BinaryBodyPicker base64="" onChange={onChange} onFilePicked={pickedB} />);
    await act(async () => reader.resolve('AAEC'));
    await waitFor(() => expect(pickedA).toHaveBeenCalledWith('AAEC'));
    expect(pickedB).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('FormDataEditor patches the row through the onItemPatch bound at pick time', async () => {
    const onChange = vi.fn();
    const patchA = vi.fn();
    const { rerender } = render(
      <FormDataEditor items={[row({})]} onChange={onChange} onItemPatch={patchA} />
    );
    fireEvent.change(screen.getByLabelText('Choose file', { selector: 'input' }), {
      target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] },
    });
    rerender(
      <FormDataEditor items={[row({ id: 'b' })]} onChange={onChange} onItemPatch={vi.fn()} />
    );
    await act(async () => reader.resolve('AAEC'));
    await waitFor(() =>
      expect(patchA).toHaveBeenCalledWith('a', {
        value: 'AAEC',
        fileName: 'logo.png',
        contentType: 'image/png',
      })
    );
    expect(onChange).not.toHaveBeenCalled();
  });
});
