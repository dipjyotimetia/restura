import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogDetail } from './LogParts';

afterEach(() => vi.unstubAllGlobals());

describe('LogDetail', () => {
  it('copies the payload it shows', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(
      <LogDetail label="Selected message" copyText="hello" onClose={vi.fn()}>
        hello
      </LogDetail>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy selected message' }));
    expect(writeText).toHaveBeenCalledWith('hello');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('offers no copy when there is nothing to copy', () => {
    render(
      <LogDetail label="Selected message" onClose={vi.fn()}>
        Null value
      </LogDetail>
    );
    expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close selected message' })).toBeInTheDocument();
  });
});
