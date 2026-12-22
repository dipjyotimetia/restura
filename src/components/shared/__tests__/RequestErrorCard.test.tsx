import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { RequestErrorCard } from '../ResponseNotices';

describe('RequestErrorCard', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useConsoleStore.setState({ isExpanded: false, activeTab: 'scripts' });
  });

  it('opens the Network console', () => {
    render(<RequestErrorCard info={{ title: 'Request failed', raw: 'x' }} url="https://a.dev" />);
    expect(screen.queryByRole('button', { name: 'Open environments' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Network console' }));
    expect(useConsoleStore.getState()).toMatchObject({ isExpanded: true, activeTab: 'network' });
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
});
