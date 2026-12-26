import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  flag: true,
  electron: false,
  applyFolderSyncSetting: vi.fn(async () => undefined),
}));

vi.mock('@/lib/shared/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/feature-flags')>()),
  useFlag: () => h.flag,
}));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => h.electron,
  getElectronAPI: () => (h.electron ? { telemetry: { setConsent: vi.fn() } } : null),
}));
vi.mock('@/store/useFileCollectionStore', () => ({
  applyFolderSyncSetting: h.applyFolderSyncSetting,
}));

import { useSettingsStore } from '@/store/useSettingsStore';
import { GeneralSection } from '../GeneralSection';

function setNarrow(narrow: boolean) {
  vi.mocked(window.matchMedia).mockImplementation(
    (query: string) =>
      ({
        matches: narrow && query.includes('max-width: 999px'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList
  );
}

describe('GeneralSection layout orientation (A6)', () => {
  beforeEach(() => setNarrow(false));

  it('notes when the window is too narrow for the side-by-side setting to apply', () => {
    setNarrow(true);
    render(<GeneralSection />);
    expect(screen.getByText(/window too narrow for side-by-side/i)).toBeInTheDocument();
  });

  it('shows no override note on wide windows', () => {
    render(<GeneralSection />);
    expect(screen.queryByText(/window too narrow/i)).toBeNull();
  });
});

describe('GeneralSection crash and error reports', () => {
  beforeEach(() => setNarrow(false));
  afterEach(() => {
    h.electron = false;
  });

  it('says in view what the desktop app sends, install ID included', () => {
    h.electron = true;
    render(<GeneralSection />);
    const note = screen.getByText(/^Reports include the error/);
    expect(note).toHaveTextContent('never your requests or responses');
    expect(note).toHaveTextContent('Each launch is also reported with a random install ID.');
  });

  it('says in view what the web app sends, which has no install ID', () => {
    render(<GeneralSection />);
    expect(screen.getByText(/^Reports include the error/)).toHaveTextContent('browser version');
    expect(screen.queryByText(/install ID/)).toBeNull();
  });
});

describe('GeneralSection collection sync and sharing (ADR 0047)', () => {
  const setOptIn = (enabled: boolean) =>
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled } },
    }));
  const toggle = () => screen.getByRole('switch', { name: 'Collection sync and sharing' });
  const help = async () => {
    fireEvent.focus(screen.getByRole('button', { name: 'About Collection sync and sharing' }));
    return (await screen.findByRole('tooltip')).textContent ?? '';
  };

  beforeEach(() => {
    setNarrow(false);
    h.flag = true;
    h.electron = false;
    h.applyFolderSyncSetting.mockClear();
    setOptIn(false);
  });
  afterEach(() => setOptIn(false));

  it.each([
    ['web', false],
    ['desktop', true],
  ])('shows one toggle on %s when the kill switch is on', async (_platform, electron) => {
    h.electron = electron;
    render(<GeneralSection />);
    expect(screen.getAllByRole('switch', { name: /sync/i })).toHaveLength(1);
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('Folder sync')).toBeNull();
    const hint = await help();
    expect(hint).toMatch(/encrypted share links/i);
    expect(hint).toMatch(/S3-compatible bucket/i);
    // Folder sync exists on desktop only, so web does not mention it.
    expect(/conflict copies in folders synced by/i.test(hint)).toBe(electron);
    expect(hint).toMatch(/nothing is uploaded until/i);
    expect(hint).toMatch(/secrets are left out/i);
    expect(hint).toMatch(/can encrypt everything on your device before upload/i);
  });

  it.each([
    ['web', false],
    ['desktop', true],
  ])('is hidden on %s when the kill switch is off', (_platform, electron) => {
    h.electron = electron;
    h.flag = false;
    render(<GeneralSection />);
    expect(screen.queryByText('Collection sync and sharing')).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Collection sync and sharing' })).toBeNull();
  });

  it('does not promise end-to-end encryption for bucket sync, where it is a per-bucket choice', async () => {
    render(<GeneralSection />);
    const text = await help();
    expect(text).not.toMatch(/bucket sync is end-to-end encrypted/i);
    expect(text).toMatch(/bucket, which can encrypt everything on your device before upload/i);
  });

  it('writes settings.collectionSync.enabled; the sync gate (not the toggle) re-applies folder sync', () => {
    render(<GeneralSection />);
    fireEvent.click(toggle());
    expect(useSettingsStore.getState().settings.collectionSync?.enabled).toBe(true);
    // One apply per click, from the gate's opt-in subscriber (App.tsx), never here too.
    expect(h.applyFolderSyncSetting).not.toHaveBeenCalled();
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle());
    expect(useSettingsStore.getState().settings.collectionSync?.enabled).toBe(false);
    expect(h.applyFolderSyncSetting).not.toHaveBeenCalled();
  });
});
