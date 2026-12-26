import { render, screen } from '@testing-library/react';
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
    expect(screen.getByLabelText('Verify SSL')).toBeInTheDocument();

    rerender(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="proxy" />);
    expect(screen.getByLabelText('Enable proxy')).toBeInTheDocument();
    expect(screen.getByLabelText('Proxy type')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('internal.example.com')).toBeInTheDocument();
  });

  it('Accent picker: clicking a preset updates the settings store', async () => {
    const user = userEvent.setup();
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="appearance" />);

    // The non-default amber preset.
    const amber = screen.getByRole('button', { name: /accent #f59e0b/i });
    await user.click(amber);

    expect(useSettingsStore.getState().settings.accent).toBe('#f59e0b');
  });

  it('Accent picker: active preset reports aria-pressed=true', () => {
    useSettingsStore.getState().updateSettings({ accent: '#22c55e' });
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="appearance" />);

    const green = screen.getByRole('button', { name: /accent #22c55e/i });
    expect(green).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders all thirteen nav sections', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    const nav = screen.getByRole('navigation', { name: /settings sections/i });
    const buttons = nav.querySelectorAll('button');
    // 13 sections per SECTIONS array (general, appearance, requests, proxy,
    // certificates, security, secrets, ai, mcp, data, updates, shortcuts, about).
    expect(buttons).toHaveLength(13);
    expect(screen.getByRole('button', { name: /^MCP Server$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^AI$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Data$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Security$/i })).toBeInTheDocument();
  });

  it('Certificates section is no longer a stub — renders the client cert UI on desktop', () => {
    vi.mocked(isElectron).mockReturnValue(true);
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="certificates" />);
    // The restored UI surfaces a "PFX / P12" format pill from CertificateOverride.
    expect(screen.getByText(/PFX \/ P12/i)).toBeInTheDocument();
    // …and the CA paste textarea is wired.
    expect(screen.getByLabelText(/paste a PEM bundle/i)).toBeInTheDocument();
  });

  it('Certificates section on web refuses client key material but keeps CA bundles', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="certificates" />);
    // mTLS is desktop-only (`http.mtls`): no key/.pfx editor on web (ADR-0007).
    expect(screen.queryByText(/PFX \/ P12/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Client certificates need the desktop app/).length).toBeGreaterThan(
      0
    );
    expect(screen.getByLabelText(/paste a PEM bundle/i)).toBeInTheDocument();
  });

  it('MCP Server section on web explains it needs the desktop app', async () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="mcp" />);
    // The section is lazy-loaded; its first import can take over findBy's 1s default.
    expect(
      await screen.findByText(/runs inside the Restura desktop app/i, {}, { timeout: 5_000 })
    ).toBeInTheDocument();
  });

  it('Secrets section on web shows DesktopOnlyBadge instead of the stub copy', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="secrets" />);
    // DesktopOnlyBadge renders the literal "Desktop only" text.
    expect(screen.getByText('Desktop only')).toBeInTheDocument();
    // The old "coming soon" stub must be gone.
    expect(screen.queryByText(/vault overview is coming/i)).not.toBeInTheDocument();
  });

  it('renders the network security controls from the feature-owned section', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="security" />);

    expect(screen.getByLabelText('Allow localhost')).toBeInTheDocument();
    expect(screen.getByLabelText('Allow private and internal IP addresses')).toBeInTheDocument();
    expect(screen.getAllByText(/cloud-metadata endpoints/i)).not.toHaveLength(0);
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
    const showAll = screen.getByRole('button', { name: /show all 10 in fixed/i });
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
    expect(screen.getByRole('link', { name: /github repository/i })).toBeInTheDocument();
  });
});
