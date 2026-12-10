import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@shared/share', () => ({
  openShareResponse: (body: string, key: string) => h.open(body, key),
}));

import { ShareFileImport } from '../ShareImportSources';

function setup() {
  const onYaml = vi.fn(async () => undefined);
  const onError = vi.fn();
  render(<ShareFileImport onYaml={onYaml} onError={onError} />);
  const button = screen.getByRole('button', { name: /Decrypt preview/ });
  const pick = (file: File | null) =>
    fireEvent.change(screen.getByLabelText('Encrypted share file'), {
      target: { files: file ? [file] : [] },
    });
  const typeKey = (value: string) =>
    fireEvent.change(screen.getByLabelText('Share file decryption key'), { target: { value } });
  return { onYaml, onError, button, pick, typeKey };
}

beforeEach(() => {
  h.open.mockReset();
});

describe('ShareFileImport', () => {
  it('stays disabled until both a file and a non-blank key are given', () => {
    const { button, pick, typeKey } = setup();
    expect(button).toBeDisabled();
    pick(new File(['{}'], 'share.json'));
    expect(button).toBeDisabled();
    typeKey('   ');
    expect(button).toBeDisabled();
    typeKey('k');
    expect(button).toBeEnabled();
    pick(null);
    expect(button).toBeDisabled();
  });

  it('decrypts with the trimmed key and stages the YAML', async () => {
    h.open.mockResolvedValue('name: x\n');
    const { button, pick, typeKey, onYaml, onError } = setup();
    pick(new File(['{"v":1}'], 'share.json'));
    typeKey('  secret-key  ');
    fireEvent.click(button);
    await waitFor(() => expect(onYaml).toHaveBeenCalledWith('name: x\n'));
    expect(h.open).toHaveBeenCalledWith('{"v":1}', 'secret-key');
    expect(onError).not.toHaveBeenCalled();
  });

  it('refuses an oversized file before reading it', async () => {
    const { button, pick, typeKey, onYaml, onError } = setup();
    const big = new File(['x'], 'big.json');
    Object.defineProperty(big, 'size', { value: 2 * 1024 * 1024 + 1 });
    pick(big);
    typeKey('k');
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe('Share file is too large.');
    expect(h.open).not.toHaveBeenCalled();
    expect(onYaml).not.toHaveBeenCalled();
  });

  it('hands decryption and staging failures to onError', async () => {
    const failure = new Error('bad key');
    h.open.mockRejectedValueOnce(failure);
    const { button, pick, typeKey, onYaml, onError } = setup();
    pick(new File(['{}'], 'share.json'));
    typeKey('k');
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
    h.open.mockResolvedValueOnce('y');
    const staging = new Error('review failed');
    onYaml.mockRejectedValueOnce(staging);
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(staging));
  });
});
