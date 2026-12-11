import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_ACCENTS } from '@/lib/shared/protocolAccent';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { GrpcRequest, HttpRequest } from '@/types';
import { AccentProvider } from '../AccentProvider';

const theme = vi.hoisted(() => ({ resolvedTheme: 'light' as string | undefined }));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: theme.resolvedTheme }) }));

const http: HttpRequest = {
  id: 'r-http',
  name: 'H',
  type: 'http',
  method: 'GET',
  url: 'https://example.com/',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};
const grpc = { ...http, id: 'r-grpc', type: 'grpc' } as unknown as GrpcRequest;

const accentVar = () => document.documentElement.style.getPropertyValue('--sp-accent');
const glowVar = () => document.documentElement.style.getPropertyValue('--sp-accent-glow-88');
const setSettings = (
  patch: Parameters<ReturnType<typeof useSettingsStore.getState>['updateSettings']>[0]
) =>
  act(() => {
    useSettingsStore.getState().updateSettings(patch);
  });

describe('AccentProvider', () => {
  let httpTab: string;
  let grpcTab: string;
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    httpTab = useRequestStore.getState().openTab(http);
    grpcTab = useRequestStore.getState().openTab(grpc);
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, accent: '#7c5cff', accentFollowsProtocol: undefined },
    }));
  });

  it('uses the preset while protocol matching is off', () => {
    render(<AccentProvider>{null}</AccentProvider>);
    expect(accentVar()).toBe('#7c5cff');
  });

  it('follows the active tab protocol when on, and falls back to the preset when off', () => {
    render(<AccentProvider>{null}</AccentProvider>);
    setSettings({ accentFollowsProtocol: true });
    expect(accentVar()).toBe(PROTOCOL_ACCENTS.grpc);

    act(() => useRequestStore.getState().switchTab(httpTab));
    expect(accentVar()).toBe(PROTOCOL_ACCENTS.http);

    act(() => useRequestStore.getState().closeTab(httpTab));
    act(() => useRequestStore.getState().closeTab(grpcTab));
    expect(accentVar()).toBe('#7c5cff');

    setSettings({ accentFollowsProtocol: false });
    expect(accentVar()).toBe('#7c5cff');
  });
});

describe('AccentProvider accent variables', () => {
  beforeEach(() => {
    theme.resolvedTheme = 'light';
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, accent: '#7c5cff', accentFollowsProtocol: undefined },
    }));
  });

  it('uses the stronger glow alphas in dark mode', () => {
    theme.resolvedTheme = 'dark';
    render(<AccentProvider>{null}</AccentProvider>);
    expect(glowVar()).toBe('rgba(124, 92, 255, 0.65)');
  });

  it('uses the light glow alphas otherwise', () => {
    render(<AccentProvider>{null}</AccentProvider>);
    expect(glowVar()).toBe('rgba(124, 92, 255, 0.53)');
  });

  it('falls back to the default cobalt accent when none is set', () => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, accent: undefined as never },
    }));
    render(<AccentProvider>{null}</AccentProvider>);
    expect(accentVar()).toBe('#2e91ff');
    expect(glowVar()).toBe('rgba(46, 145, 255, 0.53)');
  });

  it.each([
    ['a short hex', '#abc'],
    ['a non-hex value', '#zzzzzz'],
  ])('uses the cobalt glow for %s', (_label, accent) => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, accent: accent as never },
    }));
    render(<AccentProvider>{null}</AccentProvider>);
    expect(accentVar()).toBe(accent);
    expect(glowVar()).toBe('rgba(46, 145, 255, 0.53)');
  });
});

describe('AccentProvider before settings hydrate', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.density;
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, density: 'comfortable' } }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the boot density until hydration finishes, then applies and remembers it', () => {
    localStorage.setItem('restura:density', 'compact');
    document.documentElement.dataset.density = 'compact';
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(false);
    let finishHydration: (() => void) | undefined;
    vi.spyOn(useSettingsStore.persist, 'onFinishHydration').mockImplementation((listener) => {
      finishHydration = () => listener(useSettingsStore.getState());
      return () => undefined;
    });

    render(<AccentProvider>{null}</AccentProvider>);
    // Not hydrated: the boot hint's density stands and nothing is remembered.
    expect(document.documentElement.dataset.density).toBe('compact');
    expect(localStorage.getItem('restura:density')).toBe('compact');

    act(() => finishHydration?.());
    expect(document.documentElement.dataset.density).toBeUndefined();
    expect(localStorage.getItem('restura:density')).toBeNull();
  });

  it('notices a hydration that finished between render and effect', () => {
    document.documentElement.dataset.density = 'compact';
    vi.spyOn(useSettingsStore.persist, 'hasHydrated')
      .mockReturnValueOnce(false)
      .mockReturnValue(true);

    render(<AccentProvider>{null}</AccentProvider>);
    expect(document.documentElement.dataset.density).toBeUndefined();
  });
});
