import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readUrlChoice, writeUrlChoice } from '@/hooks/useUrlChoice';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { RequestErrorCard } from '../ResponseNotices';

describe('RequestErrorCard', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useConsoleStore.setState({ isExpanded: false });
    writeUrlChoice('console', 'scripts');
  });

  it('opens the console on its Network tab', () => {
    render(<RequestErrorCard info={{ title: 'Request failed', raw: 'x' }} url="https://a.dev" />);
    expect(screen.queryByRole('button', { name: 'Open environments' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open console' }));
    expect(useConsoleStore.getState()).toMatchObject({ isExpanded: true });
    expect(readUrlChoice('console')).toBe('network');
  });

  it('offers environments for an unset variable and says it once', () => {
    const opened = vi.fn();
    window.addEventListener('restura:open-environments', opened);
    const raw = 'Unresolved variable {{host}} in the URL.';
    render(<RequestErrorCard info={{ title: 'Variable not set', raw }} url="{{host}}/users" />);
    expect(screen.queryByText(/references variables with no value/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open environments' }));
    window.removeEventListener('restura:open-environments', opened);
    expect(opened).toHaveBeenCalledOnce();
  });

  it('offers what gets past the size limit', () => {
    const events: Event[] = [];
    const record = (event: Event) => events.push(event);
    window.addEventListener('restura:send-and-download', record);
    window.addEventListener('restura:open-settings', record);
    const info = { title: 'Response too large', raw: 'x', tooLarge: true } as const;
    const { rerender } = render(<RequestErrorCard info={info} url="https://a.dev" />);
    expect(screen.queryByRole('button', { name: 'Send again and download' })).toBeNull();
    rerender(<RequestErrorCard info={info} url="https://a.dev" canDownload />);
    fireEvent.click(screen.getByRole('button', { name: 'Send again and download' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change the limit' }));
    window.removeEventListener('restura:send-and-download', record);
    window.removeEventListener('restura:open-settings', record);
    expect(events.map((event) => event.type)).toEqual([
      'restura:send-and-download',
      'restura:open-settings',
    ]);
    expect((events[1] as CustomEvent).detail).toBe('requests');
  });
});
