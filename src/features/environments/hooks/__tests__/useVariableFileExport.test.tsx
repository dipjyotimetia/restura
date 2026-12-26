import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Environment } from '@/types';
import { useVariableFileExport } from '../useVariableFileExport';

const m = vi.hoisted(() => ({
  downloadJSON: vi.fn(),
  toast: { success: vi.fn(), info: vi.fn() },
}));

vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/features/collections/lib/exporters', () => ({ downloadJSON: m.downloadJSON }));

const env = (variables: Environment['variables']): Environment =>
  ({ id: 'e1', name: 'Staging', variables }) as Environment;

function exported() {
  const [file, name] = m.downloadJSON.mock.calls[0] ?? [];
  return { file: file as { values: { key: string; value: string }[] }, name };
}

describe('useVariableFileExport', () => {
  beforeEach(() => vi.clearAllMocks());

  it('downloads straight away when nothing is secret', () => {
    const { result } = renderHook(() => useVariableFileExport());
    act(() =>
      result.current.exportEnvironment(
        env([{ id: '1', key: 'baseUrl', value: 'https://api.test', enabled: true }]),
        []
      )
    );
    expect(result.current.secretsStep).toBeNull();
    expect(exported().name).toBe('Staging.postman_environment.json');
    expect(m.toast.success).toHaveBeenCalledWith('Exported Staging.postman_environment.json');
  });

  it('asks first when the file would carry secrets, and redacts on the default choice', () => {
    const { result } = renderHook(() => useVariableFileExport());
    act(() => result.current.exportGlobals({ apiToken: 'tok-123' }));
    expect(m.downloadJSON).not.toHaveBeenCalled();

    const { rerender } = render(<div>{result.current.secretsStep}</div>);
    expect(screen.getByText(/every variable is kept/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export without secrets' }));
    rerender(<div>{result.current.secretsStep}</div>);

    expect(exported().name).toBe('Globals.postman_globals.json');
    expect(exported().file.values).toEqual([
      { key: 'apiToken', value: '', type: 'default', enabled: true },
    ]);
  });

  it('writes secrets only when the user includes them', () => {
    const { result } = renderHook(() => useVariableFileExport());
    act(() => result.current.exportGlobals({ apiToken: 'tok-123' }));
    render(<div>{result.current.secretsStep}</div>);
    fireEvent.click(screen.getByRole('button', { name: 'Export with secrets' }));
    expect(exported().file.values[0]?.value).toBe('tok-123');
  });

  it('names keychain-backed and private variables in an info toast', () => {
    const { result } = renderHook(() => useVariableFileExport());
    act(() =>
      result.current.exportEnvironment(
        env([
          { id: '1', key: 'apiKey', value: '', enabled: true, secretRef: 'ref' },
          { id: '2', key: 'mine', value: 'x', enabled: true, private: true },
        ] as Environment['variables']),
        []
      )
    );
    expect(m.toast.info).toHaveBeenCalledWith(
      'Keychain secrets were exported empty (fill them in after import): apiKey'
    );
    expect(m.toast.info).toHaveBeenCalledWith('Private variables were left out: mine');
  });
});
