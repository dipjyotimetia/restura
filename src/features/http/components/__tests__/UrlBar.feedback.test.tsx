import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpMethod } from '@/types';

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));

import { UrlBar } from '../UrlBar';

function renderUrlBar(url: string) {
  const props = {
    method: 'GET' as HttpMethod,
    url,
    isLoading: false,
    onMethodChange: vi.fn(),
    onUrlChange: vi.fn(),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onOpenCodeGen: vi.fn(),
  };
  return { props, ...render(<UrlBar {...props} />) };
}

describe('UrlBar feedback', () => {
  beforeEach(() => {
    toastMocks.success.mockReset();
    toastMocks.error.mockReset();
  });

  it('validates the URL it is given on mount, with a specific message (H8)', () => {
    renderUrlBar('ftp://example.com');
    expect(screen.getByRole('alert')).toHaveTextContent(/ftp:/);
    expect(screen.getByRole('button', { name: /send request/i })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
  });

  it('re-validates when the url prop changes (H8)', () => {
    const { props, rerender } = renderUrlBar('https://example.com');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerender(<UrlBar {...props} url="https://example.com:70000" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/port "70000"/i);
    rerender(<UrlBar {...props} url="https://example.com/ok" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('names spaces while typing (H8)', () => {
    renderUrlBar('');
    fireEvent.change(screen.getByRole('textbox', { name: 'Request URL' }), {
      target: { value: 'https://exa mple.com/a' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/space/i);
  });

  it('warns about unresolved variables next to Send without blocking it (H5)', () => {
    const { props, rerender } = renderUrlBar('https://example.com');
    expect(screen.queryByTestId('unresolved-vars')).not.toBeInTheDocument();
    rerender(<UrlBar {...props} unresolvedVariables={['host', 'token']} />);
    const chip = screen.getByTestId('unresolved-vars');
    expect(chip).toHaveTextContent('2 unresolved');
    expect(chip).toHaveAccessibleName(/Unresolved variables: \{\{host\}\}, \{\{token\}\}/);
    const send = screen.getByRole('button', { name: /send request/i });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(props.onSend).toHaveBeenCalled();
  });

  it('confirms Copy URL with a toast (H9)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderUrlBar('https://example.com');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    });
    expect(writeText).toHaveBeenCalledWith('https://example.com');
    expect(toastMocks.success).toHaveBeenCalledWith('URL copied');
  });

  it('reports a failed copy (H9)', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderUrlBar('https://example.com');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    });
    expect(toastMocks.error).toHaveBeenCalled();
  });

  it('offers Send and download from the Send menu, only where it is supported', async () => {
    const { props, rerender } = renderUrlBar('https://example.com');
    expect(screen.queryByRole('button', { name: 'More ways to send' })).toBeNull();

    // Sending starts at once, as in the app.
    const onDownload = vi.fn(() =>
      rerender(<UrlBar {...props} isLoading onDownload={onDownload} />)
    );
    rerender(<UrlBar {...props} onDownload={onDownload} />);
    const more = screen.getByRole('button', { name: 'More ways to send' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: /Send and download/ }));
    expect(onDownload).toHaveBeenCalledOnce();
    expect(props.onSend).not.toHaveBeenCalled();
    rerender(<UrlBar {...props} onDownload={onDownload} />);
    expect(screen.queryByRole('menuitem')).toBeNull();

    // Kept in place, and focusable, while the request runs or cannot be sent.
    for (const blocked of [{ isLoading: true }, { url: '' }]) {
      rerender(<UrlBar {...props} {...blocked} onDownload={onDownload} />);
      const button = screen.getByRole('button', { name: 'More ways to send' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      fireEvent.keyDown(button, { key: 'Enter' });
      expect(screen.queryByRole('menuitem')).toBeNull();
    }
  });
});
