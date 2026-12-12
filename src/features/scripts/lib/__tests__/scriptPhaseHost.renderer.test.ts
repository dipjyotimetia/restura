import { DEFAULT_JUDGE_SETTINGS } from '@shared/types/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Collection, CollectionScriptPermissions } from '@/types';
import type { PmCookieAdapter, PmVaultAdapter } from '../scriptExecutor';
import { FULL_COOKIE_JAR_SETTING_LABEL, VAULT_SETTING_LABEL } from '../scriptPermissions';

const mocks = vi.hoisted(() => ({
  sendRequestOptions: [] as unknown[],
  cookieUrls: [] as Array<string | undefined>,
  realVault: { get: vi.fn(async () => 'v'), set: vi.fn(), unset: vi.fn() },
}));

vi.mock('../pmSendRequestHost', () => ({
  makeRendererSendRequest: (options: unknown) => {
    mocks.sendRequestOptions.push(options);
    return vi.fn();
  },
}));

vi.mock('../pmCookieAdapter.renderer', () => ({
  makeCookieAdapter: (url: string | undefined): PmCookieAdapter => {
    mocks.cookieUrls.push(url);
    return {
      forCurrentUrl: () => [],
      getForUrl: () => [{ name: 'c', value: '1' }],
      add: vi.fn(),
      unset: vi.fn(),
      clear: vi.fn(),
    };
  },
}));

vi.mock('@/lib/shared/vaultClient', () => ({
  makeVaultAdapter: (): PmVaultAdapter => mocks.realVault as unknown as PmVaultAdapter,
}));

import { makeRendererScriptHost } from '../scriptPhaseHost.renderer';

const initialCollections = useCollectionStore.getState().collections;
const initialSettings = useSettingsStore.getState().settings;

function grant(id: string, permissions: CollectionScriptPermissions) {
  useCollectionStore.setState({
    collections: [{ id, name: id, items: [] } as unknown as Collection],
  });
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, collectionScriptPermissions: { [id]: permissions } },
  }));
}

beforeEach(() => {
  mocks.sendRequestOptions.length = 0;
  mocks.cookieUrls.length = 0;
});

afterEach(() => {
  useCollectionStore.setState({ collections: initialCollections });
  useSettingsStore.setState({ settings: initialSettings });
});

describe('makeRendererScriptHost', () => {
  it('passes every sub-request option through when given', () => {
    const signal = new AbortController().signal;
    makeRendererScriptHost({
      variables: { base: 'https://api.example.com' },
      inheritedHeaders: { 'X-A': '1' },
      parentUrl: 'https://api.example.com/x',
      parentUrlTemplate: '{{base}}/x',
      inheritedHeaderTemplates: { 'X-A': '{{a}}' },
      secretNames: ['tok'],
      signal,
    });
    expect(mocks.sendRequestOptions[0]).toEqual({
      variables: { base: 'https://api.example.com' },
      inheritedHeaders: { 'X-A': '1' },
      parentUrl: 'https://api.example.com/x',
      parentUrlTemplate: '{{base}}/x',
      inheritedHeaderTemplates: { 'X-A': '{{a}}' },
      secretNames: ['tok'],
      signal,
    });
  });

  it('leaves out the sub-request options that were not given', () => {
    makeRendererScriptHost({ variables: {} });
    expect(mocks.sendRequestOptions[0]).toEqual({ variables: {} });
  });

  it('outside a collection: the vault is blocked and the jar is limited to the resolved host', async () => {
    const host = makeRendererScriptHost({
      variables: { base: 'https://api.example.com', tok: 'secret' },
      secretNames: ['tok'],
    });
    await expect(host.bridges?.vault?.get('k')).rejects.toThrow(/save the request/);
    expect(mocks.realVault.get).not.toHaveBeenCalled();

    const jar = host.bridges?.cookies?.('{{base}}/login');
    expect(jar?.getForUrl('https://api.example.com/')).toEqual([{ name: 'c', value: '1' }]);
    expect(() => jar?.getForUrl('https://bank.example/')).toThrow(FULL_COOKIE_JAR_SETTING_LABEL);
    expect(mocks.cookieUrls).toEqual(['{{base}}/login']);
  });

  it('with no current URL every jar call is out of scope', () => {
    const host = makeRendererScriptHost({ variables: {} });
    const jar = host.bridges?.cookies?.(undefined);
    expect(() => jar?.getForUrl('https://api.example.com/')).toThrow(/has no host yet/);
  });

  it("in a collection without a grant: the blocked vault points at the collection's settings", async () => {
    grant('c1', {});
    const host = makeRendererScriptHost({ variables: {}, collectionId: 'c1' });
    await expect(host.bridges?.vault?.get('k')).rejects.toThrow(VAULT_SETTING_LABEL);
    await expect(host.bridges?.vault?.get('k')).rejects.toThrow(/this collection's settings/);
  });

  it('in a collection that allows both: the real vault and the whole cookie jar', async () => {
    grant('c1', { vault: true, fullCookieJar: true });
    const host = makeRendererScriptHost({ variables: {}, collectionId: 'c1' });
    await expect(host.bridges?.vault?.get('k')).resolves.toBe('v');
    const jar = host.bridges?.cookies?.('https://api.example.com/');
    expect(jar?.getForUrl('https://bank.example/')).toEqual([{ name: 'c', value: '1' }]);
  });

  it('wires rs.judge only when asked for and the judge is enabled in settings', () => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, judge: { ...DEFAULT_JUDGE_SETTINGS, enabled: false } },
    }));
    expect(makeRendererScriptHost({ variables: {}, judge: true }).bridges?.judge).toBeUndefined();

    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, judge: { ...DEFAULT_JUDGE_SETTINGS, enabled: true } },
    }));
    expect(makeRendererScriptHost({ variables: {}, judge: true }).bridges?.judge).toBeTypeOf(
      'function'
    );
    expect(makeRendererScriptHost({ variables: {} }).bridges?.judge).toBeUndefined();
  });
});
