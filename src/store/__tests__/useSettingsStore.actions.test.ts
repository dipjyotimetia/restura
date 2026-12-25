import { beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings } from '@/types';
import { scrubClientCertKeyMaterial, useSettingsStore } from '../useSettingsStore';

const store = () => useSettingsStore.getState();
const settings = () => store().settings;

beforeEach(() => {
  store().resetSettings();
});

describe('proxy bypass list', () => {
  it('adds a host once and removes it', () => {
    useSettingsStore.setState(
      (s) =>
        ({
          settings: { ...s.settings, proxy: { ...s.settings.proxy, bypassList: undefined } },
        }) as never
    );
    store().addBypassHost('a.test');
    const before = settings();
    store().addBypassHost('a.test');
    expect(settings()).toBe(before);
    store().addBypassHost('b.test');
    expect(settings().proxy.bypassList).toEqual(['a.test', 'b.test']);
    store().removeBypassHost('a.test');
    expect(settings().proxy.bypassList).toEqual(['b.test']);
  });

  it('removing from a missing list leaves an empty list', () => {
    useSettingsStore.setState(
      (s) =>
        ({
          settings: { ...s.settings, proxy: { ...s.settings.proxy, bypassList: undefined } },
        }) as never
    );
    store().removeBypassHost('x');
    expect(settings().proxy.bypassList).toEqual([]);
  });
});

describe('judge settings', () => {
  it('merges over the defaults when nothing was persisted', () => {
    useSettingsStore.setState((s) => {
      const { judge: _judge, ...rest } = s.settings;
      return { settings: rest as AppSettings };
    });
    store().updateJudge({ enabled: true } as never);
    expect(settings().judge).toMatchObject({ enabled: true });
    expect(Object.keys(settings().judge ?? {}).length).toBeGreaterThan(1);
  });
});

describe('certificates', () => {
  it('sets and clears the global client and CA certificates', () => {
    store().setCaCert({ cert: 'CA' } as never);
    expect(settings().caCert).toEqual({ cert: 'CA' });
    store().setCaCert(undefined);
    expect('caCert' in settings()).toBe(false);
    store().setClientCert({ format: 'pem', cert: 'C' } as never);
    expect(settings().clientCert).toMatchObject({ cert: 'C' });
    store().setClientCert(undefined);
    expect('clientCert' in settings()).toBe(false);
  });

  it('upserts and removes per-host client certificates', () => {
    const entry = (id: string, cert: string) =>
      ({ id, host: `${id}.test`, cert: { format: 'pem', cert } }) as never;
    store().removeHostClientCert('none');
    expect(settings().clientCertificates).toEqual([]);
    store().upsertHostClientCert(entry('a', 'one'));
    store().upsertHostClientCert(entry('b', 'two'));
    store().upsertHostClientCert(entry('a', 'three'));
    expect(settings().clientCertificates?.map((c) => [c.id, c.cert.cert])).toEqual([
      ['a', 'three'],
      ['b', 'two'],
    ]);
    store().removeHostClientCert('a');
    expect(settings().clientCertificates?.map((c) => c.id)).toEqual(['b']);
  });

  it('upserts and removes per-host CA certificates', () => {
    const entry = (id: string, cert: string) => ({ id, host: `${id}.test`, cert }) as never;
    store().removeHostCaCert('none');
    expect(settings().caCertificates).toEqual([]);
    store().upsertHostCaCert(entry('a', 'one'));
    store().upsertHostCaCert(entry('b', 'two'));
    store().upsertHostCaCert(entry('a', 'three'));
    expect(settings().caCertificates).toEqual([
      { id: 'a', host: 'a.test', cert: 'three' },
      { id: 'b', host: 'b.test', cert: 'two' },
    ]);
    store().removeHostCaCert('b');
    expect(settings().caCertificates?.map((c) => c.id)).toEqual(['a']);
  });
});

describe('scrubClientCertKeyMaterial', () => {
  it('passes through a non-object', () => {
    expect(scrubClientCertKeyMaterial(null as never)).toBeNull();
  });
});

describe('persist migrate', () => {
  const migrate = (state: unknown, version: number) =>
    useSettingsStore.persist.getOptions().migrate?.(state, version);

  it('flips a pre-v4 vertical layout, and merge fills the rest of the blob', async () => {
    const out = (await migrate({ settings: { layoutOrientation: 'vertical' } }, 3)) as {
      settings: AppSettings;
    };
    expect(out.settings.layoutOrientation).toBe('horizontal');
    const merged = useSettingsStore.persist.getOptions().merge?.(out, useSettingsStore.getState());
    expect(merged?.settings.layoutOrientation).toBe('horizontal');
    expect(merged?.settings.proxy).toBeDefined();
  });

  it('keeps a vertical layout chosen since v4, and a non-object blob as is', async () => {
    const out = (await migrate({ settings: { layoutOrientation: 'vertical' } }, 4)) as {
      settings: AppSettings;
    };
    expect(out.settings.layoutOrientation).toBe('vertical');
    expect(await migrate(null, 2)).toBeNull();
  });
});

describe('resetSettings', () => {
  it('puts preferences back but never turns error reports on again', () => {
    store().updateSettings({ theme: 'light', telemetry: { errorsEnabled: false } });
    store().resetSettings();
    expect(settings().theme).not.toBe('light');
    expect(settings().telemetry).toEqual({ errorsEnabled: false });
    store().updateSettings({ telemetry: { errorsEnabled: true } });
    store().resetSettings();
    expect(settings().telemetry).toEqual({ errorsEnabled: true });
  });

  it('keeps the number of history items: a lower one would delete history', () => {
    store().updateSettings({ maxHistoryItems: 1000 });
    store().resetSettings();
    expect(settings().maxHistoryItems).toBe(1000);
  });
});
