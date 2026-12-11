import { afterEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { Collection, CollectionScriptPermissions } from '@/types';
import {
  effectiveCollectionScriptPermissions,
  readCollectionScriptPermissions,
  writeCollectionScriptPermissions,
} from '../scriptPermissionsStore';

const collection = (id: string) => ({ id, name: id, items: [] }) as unknown as Collection;

function setStored(all: Record<string, CollectionScriptPermissions> | undefined) {
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, collectionScriptPermissions: all },
  }));
}

const initialCollections = useCollectionStore.getState().collections;
const initialSettings = useSettingsStore.getState().settings;

afterEach(() => {
  useCollectionStore.setState({ collections: initialCollections });
  useSettingsStore.setState({ settings: initialSettings });
});

describe('effectiveCollectionScriptPermissions', () => {
  it('is everything-off for a request outside any collection', () => {
    setStored({ c1: { vault: true } });
    expect(effectiveCollectionScriptPermissions(undefined)).toEqual({});
  });

  it('returns the stored grant when the id names exactly one collection', () => {
    useCollectionStore.setState({ collections: [collection('c1'), collection('c2')] });
    setStored({ c1: { vault: true, fullCookieJar: true } });
    expect(effectiveCollectionScriptPermissions('c1')).toEqual({
      vault: true,
      fullCookieJar: true,
    });
    expect(effectiveCollectionScriptPermissions('c2')).toEqual({});
  });

  it('is everything-off when the id is unknown or shared by an imported copy', () => {
    setStored({ c1: { vault: true } });
    useCollectionStore.setState({ collections: [] });
    expect(effectiveCollectionScriptPermissions('c1')).toEqual({});
    useCollectionStore.setState({ collections: [collection('c1'), collection('c1')] });
    expect(effectiveCollectionScriptPermissions('c1')).toEqual({});
  });
});

describe('readCollectionScriptPermissions / writeCollectionScriptPermissions', () => {
  it('stores only the switches that are on, beside other collections', () => {
    setStored({ other: { vault: true } });
    writeCollectionScriptPermissions('c1', { vault: false, fullCookieJar: true });
    expect(useSettingsStore.getState().settings.collectionScriptPermissions).toEqual({
      other: { vault: true },
      c1: { fullCookieJar: true },
    });
    writeCollectionScriptPermissions('c1', { vault: true });
    expect(readCollectionScriptPermissions('c1')).toEqual({ vault: true });
  });

  it('removes an all-off entry, and starts from an empty map when none is stored', () => {
    setStored(undefined);
    writeCollectionScriptPermissions('c1', {});
    expect(useSettingsStore.getState().settings.collectionScriptPermissions).toEqual({});
    writeCollectionScriptPermissions('c1', { vault: true });
    writeCollectionScriptPermissions('c1', { vault: false, fullCookieJar: false });
    expect(useSettingsStore.getState().settings.collectionScriptPermissions).toEqual({});
    expect(readCollectionScriptPermissions('c1')).toEqual({});
  });
});
