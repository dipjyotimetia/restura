import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import WelcomeOnboarding, { REPLAY_ONBOARDING_EVENT } from '../WelcomeOnboarding';

// jsdom localStorage is empty, so secureStorage.get(ONBOARDING_KEY) is null and
// the dialog opens on its own (after a 500ms timer).

async function advanceToPrivacyStep(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText('Send your first request', undefined, { timeout: 2000 });
  // Click "Next" until the privacy step appears (its button becomes "Get
  // Started", so the loop stops once there's no "Next" button left).
  for (let i = 0; i < 10 && !screen.queryByText('Help improve Restura'); i++) {
    await user.click(screen.getByRole('button', { name: /next/i }));
  }
}

describe('WelcomeOnboarding privacy step', () => {
  afterEach(() => {
    // Restore the default so the mutation doesn't leak into other tests.
    act(() => {
      useSettingsStore.getState().updateSettings({ telemetry: { errorsEnabled: true } });
    });
    localStorage.clear();
  });

  it('shows a telemetry toggle reflecting the on-by-default state', async () => {
    const user = userEvent.setup();
    render(<WelcomeOnboarding />);

    await advanceToPrivacyStep(user);

    const toggle = screen.getByRole('switch', { name: 'Send crash and error reports' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('disables telemetry in the settings store when toggled off', async () => {
    const user = userEvent.setup();
    render(<WelcomeOnboarding />);

    await advanceToPrivacyStep(user);
    const toggle = screen.getByRole('switch', { name: 'Send crash and error reports' });
    await user.click(toggle);

    await waitFor(() => {
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(useSettingsStore.getState().settings.telemetry?.errorsEnabled).toBe(false);
    });
  });

  it('Skip Tour lands on the privacy step instead of dismissing it', async () => {
    const user = userEvent.setup();
    render(<WelcomeOnboarding />);
    await screen.findByText('Send your first request', undefined, { timeout: 2000 });

    await user.click(screen.getByRole('button', { name: /skip tour/i }));

    expect(screen.getByText('Help improve Restura')).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: 'Send crash and error reports' })
    ).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
  });

  it('Escape routes to the privacy step first, and only completes from there', async () => {
    const user = userEvent.setup();
    render(<WelcomeOnboarding />);
    await screen.findByText('Send your first request', undefined, { timeout: 2000 });

    await user.keyboard('{Escape}');
    expect(screen.getByText('Help improve Restura')).toBeInTheDocument();
    expect(localStorage.length).toBe(0);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(localStorage.length).toBeGreaterThan(0);
  });

  it('Back returns to the previous step', async () => {
    const user = userEvent.setup();
    render(<WelcomeOnboarding />);
    await screen.findByText('Send your first request', undefined, { timeout: 2000 });
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /next/i }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Send your first request')).toBeInTheDocument();
  });

  it('shows the multi-protocol step but hides the desktop-only AI step on web', async () => {
    // jsdom has no window.electron, so isElectron() is false → AI step filtered.
    const user = userEvent.setup();
    render(<WelcomeOnboarding />);
    await screen.findByText('Send your first request', undefined, { timeout: 2000 });

    const seenTitles: string[] = [];
    for (let i = 0; i < 12; i++) {
      seenTitles.push(screen.getByRole('heading', { level: 3 }).textContent ?? '');
      const next = screen.queryByRole('button', { name: /next/i });
      if (!next) break;
      await user.click(next);
    }

    expect(seenTitles).toContain('One client, every protocol');
    expect(seenTitles).not.toContain('Ask the AI assistant');
  });

  it('stays closed when autoOpen is off, but still opens on replay', async () => {
    render(<WelcomeOnboarding autoOpen={false} />);
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.queryByText('Send your first request')).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event(REPLAY_ONBOARDING_EVENT));
    });
    expect(await screen.findByText('Send your first request')).toBeInTheDocument();
  });

  it('opens immediately with openOnMount (lazily mounted after the replay event)', () => {
    render(<WelcomeOnboarding autoOpen={false} openOnMount />);
    expect(screen.getByText('Send your first request')).toBeInTheDocument();
  });
});
