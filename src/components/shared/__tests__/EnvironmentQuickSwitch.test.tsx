import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EnvironmentAnnouncer,
  EnvironmentQuickSwitch,
} from '@/components/shared/EnvironmentQuickSwitch';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';

const seed = (count: number) =>
  useEnvironmentStore.setState({
    environments: Array.from({ length: count }, (_, i) => ({
      id: `env-${i}`,
      name: `Tenant ${i}`,
      variables: [],
    })),
    activeEnvironmentId: null,
  });

const onOpenManager = vi.fn();
const open = async () => {
  render(<EnvironmentQuickSwitch onOpenManager={onOpenManager} />);
  await userEvent.click(screen.getByRole('button', { name: /^Switch environment/ }));
};
const names = () => screen.getAllByRole('menuitemradio').map((item) => item.textContent);
const active = () => useEnvironmentStore.getState().activeEnvironmentId;

describe('EnvironmentQuickSwitch', () => {
  beforeEach(() => onOpenManager.mockClear());

  it('opens the manager directly while there is no environment', async () => {
    seed(0);
    await open();
    expect(onOpenManager).toHaveBeenCalledOnce();
  });

  it('shows the active environment, and says so when there is none or it was deleted', () => {
    seed(2);
    render(
      <>
        <EnvironmentQuickSwitch onOpenManager={onOpenManager} />
        <EnvironmentAnnouncer />
      </>
    );
    const button = (name: string) =>
      screen.getByRole('button', { name: `Switch environment (current: ${name})` });
    const activate = (id: string) =>
      act(() => {
        useEnvironmentStore.setState({ activeEnvironmentId: id });
      });
    expect(button('No environment')).toHaveTextContent('No environment');
    activate('env-1');
    expect(button('Tenant 1')).toHaveTextContent('Tenant 1');
    expect(screen.getByRole('status')).toHaveTextContent('Environment: Tenant 1');
    activate('gone');
    expect(button('No environment')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Environment: No environment');
  });

  it('keeps a short list plain', async () => {
    seed(3);
    await open();
    expect(screen.queryByLabelText('Filter environments')).toBeNull();
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Tenant 1' }));
    expect(active()).toBe('env-1');
  });

  it('scrolls a long list apart from "Manage environments…"', async () => {
    seed(30);
    await open();
    const manage = screen.getByRole('menuitem', { name: 'Manage environments…' });
    const scroller = screen.getAllByRole('menuitemradio')[0]?.parentElement;
    expect(scroller?.className).toMatch(/\boverflow-y-auto\b/);
    expect(scroller?.contains(manage)).toBe(false);
    await userEvent.click(manage);
    expect(onOpenManager).toHaveBeenCalledOnce();
  });

  it('filters by what is typed and picks the first match on Enter', async () => {
    seed(30);
    await open();
    await userEvent.keyboard('nt 2');
    expect(screen.getByLabelText('Filter environments')).toHaveValue('nt 2');
    await userEvent.clear(screen.getByLabelText('Filter environments'));
    await userEvent.type(screen.getByLabelText('Filter environments'), 'tenant 27');
    expect(names()).toEqual(['Tenant 27']);
    await userEvent.keyboard('{Enter}');
    expect(active()).toBe('env-27');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('moves from the filter into the list with the arrow key', async () => {
    seed(30);
    await open();
    await userEvent.type(screen.getByLabelText('Filter environments'), 'tenant 1{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'Tenant 1' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(active()).toBe('env-1');
  });

  it('says when nothing matches', async () => {
    seed(30);
    await open();
    await userEvent.type(screen.getByLabelText('Filter environments'), 'zzz{Enter}');
    expect(screen.getByText('No matching environment')).toBeInTheDocument();
    expect(active()).toBeNull();
  });
});
