import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FeatureSettingsDrawer from '@/features/settings/SettingsDrawer';
import { isElectron } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import SettingsDrawer from '../SettingsDrawer';

// next-themes hook — return a stable theme without trying to read CSS or storage.
vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'dark', resolvedTheme: 'dark', setTheme: vi.fn() }),
}));

// platform — default to web; some sections check isElectron().
vi.mock('@/lib/shared/platform', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    isElectron: vi.fn(() => false),
    getElectronAPI: vi.fn(() => null),
  };
});

function resetSettings() {
  // Reset accent to the cobalt default between tests so the accent picker
  // assertions are deterministic.
  useSettingsStore.getState().updateSettings({ accent: '#2e91ff' });
}

describe('SettingsDrawer', () => {
  beforeEach(() => {
    resetSettings();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(isElectron).mockReturnValue(false);
  });

  it('keeps the shared import as a compatibility wrapper for the feature-owned drawer', () => {
    expect(SettingsDrawer).toBe(FeatureSettingsDrawer);
  });

  it('lands on the General section by default', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    // H1 text "General" is in the rendered section.
    expect(screen.getAllByText('General').length).toBeGreaterThan(0);
  });

  it('initialSection prop opens the drawer on the requested section', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="shortcuts" />);
    // The Shortcuts section has a "Shortcuts" H1.
    const headings = screen.getAllByText('Shortcuts');
    // At least the H1 in the section content + the nav rail label.
    expect(headings.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps request and proxy controls available through the feature-owned sections', () => {
    const { rerender } = render(
      <SettingsDrawer open onOpenChange={vi.fn()} initialSection="requests" />
    );
    expect(screen.getAllByLabelText('Default timeout in seconds')).not.toHaveLength(0);
    // The browser decides about certificates on web, so the setting is not offered there.
    expect(screen.queryByLabelText('Verify SSL certificates')).toBeNull();
    vi.mocked(isElectron).mockReturnValue(true);
    rerender(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="appearance" />);
    rerender(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="requests" />);
    expect(screen.getByLabelText('Verify SSL certificates')).toBeInTheDocument();

    rerender(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="proxy" />);
    fireEvent.click(screen.getByLabelText('Enable proxy'));
    expect(screen.getByLabelText('Proxy type')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('internal.example.com')).toBeInTheDocument();
  });

  it('Accent picker: clicking a preset updates the settings store', async () => {
    const user = userEvent.setup();
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="appearance" />);

    // The non-default amber preset.
    const amber = screen.getByRole('button', { name: 'Accent amber' });
    await user.click(amber);

    expect(useSettingsStore.getState().settings.accent).toBe('#f59e0b');
  });

  it('Accent picker: active preset reports aria-pressed=true', () => {
    useSettingsStore.getState().updateSettings({ accent: '#22c55e' });
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="appearance" />);

    const green = screen.getByRole('button', { name: 'Accent green' });
    expect(green).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    // general, appearance, requests, proxy, security, data, updates, shortcuts, about.
    ['web', false, 9],
    // …and certificates, secrets, ai and mcp, where nothing works without the desktop app.
    ['desktop', true, 13],
  ])('lists the sections that work on %s', (_name, electron, count) => {
    vi.mocked(isElectron).mockReturnValue(electron);
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    const nav = screen.getByRole('navigation', { name: /settings sections/i });
    const buttons = nav.querySelectorAll('button');
    expect(buttons).toHaveLength(count);
    expect(screen.queryAllByRole('button', { name: /^MCP Server$/i })).toHaveLength(
      electron ? 1 : 0
    );
    expect(screen.queryAllByRole('button', { name: /^AI$/i })).toHaveLength(electron ? 1 : 0);
    expect(screen.getByRole('button', { name: /^Data$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Security$/i })).toBeInTheDocument();
  });

  it('Certificates section is no longer a stub — renders the client cert UI on desktop', () => {
    vi.mocked(isElectron).mockReturnValue(true);
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="certificates" />);
    // The restored UI surfaces a "PFX or P12" format pill from CertificateOverride.
    expect(screen.getByText(/PFX or P12/i)).toBeInTheDocument();
    // …and the CA paste textarea is wired.
    expect(screen.getByLabelText('PEM bundle')).toBeInTheDocument();
  });

  it('Certificates section on web refuses client key material and says it needs the desktop app', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="certificates" />);
    // mTLS is desktop-only (`http.mtls`): no key/.pfx editor on web (ADR-0007).
    expect(screen.queryByText(/PFX or P12/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Client certificate (mTLS)')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add client certificate/i })).toBeNull();
    expect(screen.queryByLabelText('PEM bundle')).toBeNull();
    expect(screen.getByText(/needs the Restura desktop app/)).toBeInTheDocument();
  });

  it('renders the network security controls from the feature-owned section', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="security" />);

    expect(screen.getByLabelText('Allow localhost')).toBeInTheDocument();
    expect(screen.getByLabelText('Allow private network addresses')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'About Allow private network addresses' })
    ).toBeInTheDocument();
  });

  it('shows published release notes inside the Updates section', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            version: 1,
            generated_at: '2026-07-12T00:00:00Z',
            releases: [
              {
                id: 7,
                tag_name: 'v1.4.0',
                name: 'Restura 1.4.0',
                body: `## Highlights

- **MCP:** In-app release notes

## Upgrade notes

- No action required.

## Fixed

- **HTTP:** Fixed redirect handling. (#1541) ([\`2777122\`](https://github.com/dipjyotimetia/restura/commit/2777122bab96))
- ![tracker](https://tracker.example/pixel.png)
${Array.from({ length: 8 }, (_, i) => `- Small fix ${i + 1}`).join('\n')}`,
                html_url: 'https://github.com/dipjyotimetia/restura/releases/tag/v1.4.0',
                published_at: '2026-07-12T00:00:00Z',
                prerelease: false,
              },
            ],
          })
        )
      )
    );

    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="updates" />);

    expect(await screen.findByRole('heading', { name: /release notes/i })).toBeInTheDocument();
    expect(screen.getAllByText('Restura 1.4.0')).toHaveLength(2);
    expect(screen.getByText(/in-app release notes/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^highlights$/i })).toBeInTheDocument();
    expect(screen.getByText(/no action required/i)).toBeInTheDocument();
    // Changes are readable without a click; only the tail of a long list is folded.
    expect(screen.getByText(/fixed redirect handling/i)).toBeInTheDocument();
    expect(screen.queryByText('2777122')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open #1541 on github/i })).toHaveAttribute(
      'href',
      'https://github.com/dipjyotimetia/restura/pull/1541'
    );
    expect(screen.queryByText('Small fix 8')).not.toBeInTheDocument();
    const showAll = screen.getByRole('button', { name: /show more in fixed/i });
    expect(showAll).toHaveAttribute('aria-expanded', 'false');
    await user.click(showAll);
    expect(screen.getByText('Small fix 8')).toBeInTheDocument();
    expect(screen.queryByAltText('tracker')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /open v1\.4\.0 on github/i })).toHaveAttribute(
      'href',
      'https://github.com/dipjyotimetia/restura/releases/tag/v1.4.0'
    );
  });

  it('does not show a personal author profile in About', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="about" />);

    expect(screen.queryByText('Dipjyoti Metia')).not.toBeInTheDocument();
    expect(screen.queryByText(/creator & maintainer/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'GitHub' })).toBeInTheDocument();
  });

  it('offers the desktop app in About on web only', () => {
    const { unmount } = render(
      <SettingsDrawer open onOpenChange={vi.fn()} initialSection="about" />
    );
    expect(screen.getByRole('link', { name: 'Download desktop app' })).toHaveAttribute(
      'href',
      expect.stringContaining('/releases')
    );
    unmount();
    vi.mocked(isElectron).mockReturnValue(true);
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="about" />);
    expect(screen.queryByRole('link', { name: 'Download desktop app' })).toBeNull();
  });
});
