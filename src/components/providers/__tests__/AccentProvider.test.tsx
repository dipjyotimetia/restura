import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROTOCOL_ACCENTS } from '@/lib/shared/protocolAccent';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { GrpcRequest, HttpRequest } from '@/types';
import { AccentProvider } from '../AccentProvider';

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
