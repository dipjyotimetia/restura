import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import { StreamPanes, StreamSplit } from '../StreamSplit';

function Log() {
  const [paused, setPaused] = useState(false);
  return (
    <button type="button" aria-pressed={paused} onClick={() => setPaused(true)}>
      Pause updates
    </button>
  );
}

const view = (optionsOpen: boolean) => (
  <StreamSplit
    config={optionsOpen && <p>Connection settings</p>}
    log={<StreamPanes log={<Log />} detail={null} compose={<p>Compose</p>} />}
  />
);

const separators = () => screen.getAllByRole('separator');

afterEach(() => useSettingsStore.getState().updateSettings({ streamSplit: undefined }));

describe('StreamSplit', () => {
  it('keeps the state of the log while Options opens and closes', () => {
    const { rerender } = render(view(false));
    expect(screen.queryByText('Connection settings')).toBeNull();
    const button = screen.getByRole('button', { name: 'Pause updates' });
    fireEvent.click(button);

    rerender(view(true));
    expect(screen.getByText('Connection settings')).toBeInTheDocument();
    expect(screen.getByRole('button')).toBe(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');

    rerender(view(false));
    expect(screen.queryByText('Connection settings')).toBeNull();
    expect(screen.getByRole('button')).toBe(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps both divider positions, and shows no divider beside closed Options', () => {
    const { rerender } = render(view(true));
    const [options, compose] = separators();
    fireEvent.keyDown(options!, { key: 'ArrowDown' });
    fireEvent.keyDown(compose!, { key: 'ArrowUp' });
    expect(options).toHaveAttribute('aria-valuenow', '45');
    expect(compose).toHaveAttribute('aria-valuenow', '59');

    rerender(view(false));
    expect(separators()).toEqual([compose]);
    expect(compose).toHaveAttribute('aria-valuenow', '59');

    rerender(view(true));
    expect(separators()[0]).toHaveAttribute('aria-valuenow', '45');
    expect(separators()[1]).toHaveAttribute('aria-valuenow', '59');
  });
});
