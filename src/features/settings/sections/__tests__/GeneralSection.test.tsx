import { fireEvent, render, screen, within } from '@testing-library/react';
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
        matches: narrow && query.includes('max-width: 1279px'),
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

describe('GeneralSection collection sync & sharing (ADR 0047)', () => {
  const setOptIn = (enabled: boolean) =>
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, collectionSync: { enabled } },
    }));
  const group = () =>
    screen.getByText('Collection sync & sharing').closest('section') as HTMLElement;
  const toggle = () => screen.getByRole('switch', { name: 'Turn on collection sync & sharing' });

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
  ])('shows one toggle on %s when the kill switch is on', (_platform, electron) => {
    h.electron = electron;
    render(<GeneralSection />);
    expect(within(group()).getAllByRole('switch')).toHaveLength(1);
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('Folder sync')).toBeNull();
    const hint = group().textContent ?? '';
    expect(hint).toMatch(/encrypted share links/i);
    expect(hint).toMatch(/S3-compatible bucket/i);
    expect(hint).toMatch(/on desktop/i);
    expect(hint).toMatch(/conflict copies/i);
    expect(hint).toMatch(/nothing is uploaded until/i);
    expect(hint).toMatch(/secrets are stripped/i);
    expect(hint).toMatch(/can encrypt everything on your device before upload/i);
    expect(hint).toMatch(/off by default/i);
  });

  it.each([
    ['web', false],
    ['desktop', true],
  ])('is hidden on %s when the kill switch is off', (_platform, electron) => {
    h.electron = electron;
    h.flag = false;
    render(<GeneralSection />);
    expect(screen.queryByText('Collection sync & sharing')).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Turn on collection sync & sharing' })).toBeNull();
  });

  it('does not promise end-to-end encryption for bucket sync, where it is a per-bucket choice', () => {
    render(<GeneralSection />);
    const text = group().textContent ?? '';
    expect(text).not.toMatch(/bucket sync is end-to-end encrypted/i);
    expect(text).toMatch(/bucket sync can encrypt everything on your device before upload/i);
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
