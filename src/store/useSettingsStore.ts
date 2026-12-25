import { RESPONSE_LIMIT_MB } from '@shared/protocol/proxy-limits';
import { isSecretHandle, unwrapSecret } from '@shared/secrets/secret-ref';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { createRewriteAfterHydrate } from '@/lib/shared/persistence/rewriteAfterHydrate';
import { isPersistedRecord, passthroughStep } from '@/lib/shared/persistence/steps';
import type { MigrationStep } from '@/lib/shared/persistence/types';
import { validatePersistedSettings } from '@/lib/shared/store-validators';
import type {
  AppSettings,
  CaCert,
  ClientCert,
  HostCaCert,
  HostClientCert,
  JudgeSettings,
  ProxyConfig,
} from '@/types';
import {
  DEFAULT_AUTO_UPDATE_SETTINGS,
  DEFAULT_COLLECTION_SYNC_SETTINGS,
  DEFAULT_JUDGE_SETTINGS,
} from '@/types';

interface SettingsState {
  settings: AppSettings;

  // Actions
  updateSettings: (updates: Partial<AppSettings>) => void;
  updateProxy: (updates: Partial<ProxyConfig>) => void;
  resetSettings: () => void;
  setProxyEnabled: (enabled: boolean) => void;
  /**
   * Merge into the proxy `auth` block, auto-omitting it once both username and
   * password resolve empty. Keeps the "no empty auth object" invariant in one
   * place instead of in every caller. Mirrors `updateProxy`.
   */
  updateProxyAuth: (updates: Partial<NonNullable<ProxyConfig['auth']>>) => void;
  addBypassHost: (host: string) => void;
  removeBypassHost: (host: string) => void;
  // Semantic-assertion judge actions
  updateJudge: (updates: Partial<JudgeSettings>) => void;
  // Certificate actions
  setClientCert: (cert: ClientCert | undefined) => void;
  setCaCert: (ca: CaCert | undefined) => void;
  // Per-domain certificate actions (desktop-only)
  upsertHostClientCert: (entry: HostClientCert) => void;
  removeHostClientCert: (id: string) => void;
  upsertHostCaCert: (entry: HostCaCert) => void;
  removeHostCaCert: (id: string) => void;
}

// EOPT: omit optional fields rather than initialising them to undefined.
const defaultProxyConfig: ProxyConfig = {
  enabled: false,
  type: 'http',
  host: '',
  port: 8080,
  bypassList: ['localhost', '127.0.0.1', '::1'],
};

const defaultSettings: AppSettings = {
  proxy: defaultProxyConfig,
  defaultTimeout: 30000, // 30 seconds
  followRedirects: true,
  maxRedirects: 10,
  maxResponseMb: RESPONSE_LIMIT_MB.default,
  verifySsl: true,
  autoSaveHistory: true,
  maxHistoryItems: 100,
  theme: 'dark',
  // Layout settings
  layoutOrientation: 'horizontal',
  requestResponseSplit: 50,
  // Security settings - allow localhost by default for development convenience
  allowLocalhost: true,
  allowPrivateIPs: false,
  // Telemetry defaults to ON (opt-out): error reports are sent to
  // /api/telemetry/error (web) and Sentry (desktop). Users can disable it; the
  // flag is mirrored to the Electron main process to gate Sentry.
  telemetry: { errorsEnabled: true },
  // Spatial Depth default accent — richer cobalt
  accent: '#2e91ff',
  // Desktop auto-updater: download in the background on the stable channel.
  autoUpdate: DEFAULT_AUTO_UPDATE_SETTINGS,
  // Semantic-assertion judge (rs.judge). Safe-by-default; see DEFAULT_JUDGE_SETTINGS.
  judge: DEFAULT_JUDGE_SETTINGS,
  // Collection sync and sharing (ADR 0047): opt-in, off by default.
  collectionSync: DEFAULT_COLLECTION_SYNC_SETTINGS,
  // clientCert and caCert intentionally omitted (optional under EOPT)
};

/**
 * A client certificate without its private material: the PEM private `key`,
 * the `.p12`/`.pfx` bundle (which contains the key) and an inline passphrase.
 * A keychain-handle passphrase is kept (it is not plaintext, ADR-0007).
 */
export function withoutClientCertKeyMaterial(cert: ClientCert): ClientCert {
  const holds =
    'key' in cert || 'pfx' in cert || ('passphrase' in cert && !isSecretHandle(cert.passphrase));
  // Same object when there is nothing to remove (callers detect a change by reference).
  if (!holds) return cert;
  const { key: _key, pfx: _pfx, passphrase, ...rest } = cert;
  return isSecretHandle(passphrase) ? { ...rest, passphrase } : rest;
}

/**
 * mTLS only takes effect where Node TLS presents the certificate (desktop; see
 * the `http.mtls` capability). Elsewhere — hosted web and self-host, whose
 * IndexedDB is not encrypted at rest — the private material is never held or
 * persisted (ADR-0007). On desktop the settings record is encrypted at rest
 * with a safeStorage-wrapped key, so the material is kept.
 */
export function clientCertKeyMaterialAllowed(): boolean {
  return hasCapability('http.mtls');
}

/**
 * Settings with every client certificate's private material removed (web).
 * Same object (and same nested objects) when there was nothing to remove.
 */
export function scrubClientCertKeyMaterial(settings: AppSettings): AppSettings {
  if (!settings || typeof settings !== 'object') return settings;
  let next = settings;
  if (settings.clientCert && typeof settings.clientCert === 'object') {
    const clientCert = withoutClientCertKeyMaterial(settings.clientCert);
    if (clientCert !== settings.clientCert) next = { ...next, clientCert };
  }
  if (Array.isArray(settings.clientCertificates)) {
    let changed = false;
    const clientCertificates = settings.clientCertificates.map((entry) => {
      if (!entry?.cert || typeof entry.cert !== 'object') return entry;
      const cert = withoutClientCertKeyMaterial(entry.cert);
      if (cert === entry.cert) return entry;
      changed = true;
      return { ...entry, cert };
    });
    if (changed) next = { ...next, clientCertificates };
  }
  return next;
}

/** Persisted schema version: one step per bump below; the newer-row guard reads it too. */
const SETTINGS_STORE_VERSION = 5;

/**
 * `merge` only scrubs memory: a same-version row (e.g. a restored backup) would
 * keep plaintext on disk until the next write.
 */
const rewriteAfterHydrate = createRewriteAfterHydrate();

function scrubForPlatform(settings: AppSettings): AppSettings {
  return clientCertKeyMaterialAllowed() ? settings : scrubClientCertKeyMaterial(settings);
}

function certForPlatform(cert: ClientCert): ClientCert {
  return clientCertKeyMaterialAllowed() ? cert : withoutClientCertKeyMaterial(cert);
}

/**
 * One step per version bump; each is total. Validation and the platform scrub
 * run in `merge` on every hydration, so the steps only carry what changed at
 * each version. __tests__/storeUpgrades.test.ts hydrates a fixture of every
 * released version.
 */
export const settingsMigrationSteps: MigrationStep[] = [
  // v1 rows lived in localStorage; the Dexie move kept the shape.
  passthroughStep(1, 'dexie-storage'),
  // v3: auto-update preferences added; `merge` backfills them from the defaults.
  passthroughStep(2, 'auto-update-settings'),
  // v4: the default layout changed from vertical to horizontal. v3 persisted a
  // concrete 'vertical' default, so a deliberate vertical choice is
  // indistinguishable from the old default — this one-time flip therefore
  // resets ALL vertical users to horizontal. Acceptable for a cosmetic,
  // toggle-reversible setting. Only rows from before v4 get it: a later version
  // bump must not undo a vertical layout chosen since.
  {
    name: 'horizontal-layout-default',
    fromVersion: 3,
    apply: (state) => {
      if (!isPersistedRecord(state) || !isPersistedRecord(state.settings)) return { state };
      if (state.settings.layoutOrientation !== 'vertical') return { state };
      return {
        state: { ...state, settings: { ...state.settings, layoutOrientation: 'horizontal' } },
      };
    },
  },
  // v5: client-cert private key / pfx / inline passphrase removed from
  // web-persisted settings. `merge` repeats the scrub on every hydration (a
  // restored backup can be same-version); doing it here as well means the
  // upgrade write already holds the scrubbed row.
  {
    name: 'web-client-cert-scrub',
    fromVersion: 4,
    apply: (state) => {
      if (!isPersistedRecord(state) || !isPersistedRecord(state.settings)) return { state };
      const settings = state.settings as unknown as AppSettings;
      const scrubbed = scrubForPlatform(settings);
      return { state: scrubbed === settings ? state : { ...state, settings: scrubbed } };
    },
  },
];

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      settings: defaultSettings,

      updateSettings: (updates) =>
        set((state) => ({
          settings: { ...state.settings, ...updates },
        })),

      updateProxy: (updates) =>
        set((state) => ({
          settings: {
            ...state.settings,
            proxy: { ...state.settings.proxy, ...updates },
          },
        })),

      // A choice about what leaves the device is not a preference to reset: turning
      // error reports back on is for the user to do. Nor is the history cap: a lower
      // one deletes entries (store/lib/historyCap.ts).
      resetSettings: () =>
        set((state) => ({
          settings: {
            ...defaultSettings,
            telemetry: { errorsEnabled: state.settings.telemetry?.errorsEnabled !== false },
            maxHistoryItems: state.settings.maxHistoryItems,
          },
        })),

      setProxyEnabled: (enabled) =>
        set((state) => ({
          settings: {
            ...state.settings,
            proxy: { ...state.settings.proxy, enabled },
          },
        })),

      updateProxyAuth: (updates) =>
        set((state) => {
          const current = state.settings.proxy.auth ?? { username: '', password: '' };
          const next = { ...current, ...updates };
          // Omit the whole `auth` block once both fields resolve empty (a handle
          // unwraps to a masked placeholder, so only genuinely-empty inline
          // values clear it). EOPT: drop the key rather than store undefined.
          // A chosen sign-in method stays, though: Kerberos has neither.
          const basic = (next.scheme ?? 'basic') === 'basic';
          if (basic && !next.username && !unwrapSecret(next.password)) {
            const { auth: _omit, ...rest } = state.settings.proxy;
            void _omit;
            return { settings: { ...state.settings, proxy: rest } };
          }
          return {
            settings: {
              ...state.settings,
              proxy: { ...state.settings.proxy, auth: next },
            },
          };
        }),

      addBypassHost: (host) =>
        set((state) => {
          const currentList = state.settings.proxy.bypassList || [];
          if (currentList.includes(host)) {
            return state;
          }
          return {
            settings: {
              ...state.settings,
              proxy: {
                ...state.settings.proxy,
                bypassList: [...currentList, host],
              },
            },
          };
        }),

      removeBypassHost: (host) =>
        set((state) => ({
          settings: {
            ...state.settings,
            proxy: {
              ...state.settings.proxy,
              bypassList: (state.settings.proxy.bypassList || []).filter((h) => h !== host),
            },
          },
        })),

      updateJudge: (updates) =>
        set((state) => {
          // Merge over the persisted value or the defaults (pre-judge persisted
          // state has no `judge` field).
          const current: JudgeSettings = state.settings.judge ?? DEFAULT_JUDGE_SETTINGS;
          return {
            settings: { ...state.settings, judge: { ...current, ...updates } },
          };
        }),

      setClientCert: (cert) =>
        set((s) => {
          // EOPT: omit `clientCert` when clearing rather than setting undefined.
          const { clientCert: _omit, ...rest } = s.settings;
          void _omit;
          return {
            settings: cert === undefined ? rest : { ...rest, clientCert: certForPlatform(cert) },
          };
        }),

      setCaCert: (ca) =>
        set((s) => {
          // EOPT: omit `caCert` when clearing rather than setting undefined.
          const { caCert: _omit, ...rest } = s.settings;
          void _omit;
          return {
            settings: ca === undefined ? rest : { ...rest, caCert: ca },
          };
        }),

      upsertHostClientCert: (entry) =>
        set((s) => {
          const list = s.settings.clientCertificates ?? [];
          const safe = { ...entry, cert: certForPlatform(entry.cert) };
          const idx = list.findIndex((c) => c.id === entry.id);
          const next = idx >= 0 ? list.map((c) => (c.id === entry.id ? safe : c)) : [...list, safe];
          return { settings: { ...s.settings, clientCertificates: next } };
        }),

      removeHostClientCert: (id) =>
        set((s) => ({
          settings: {
            ...s.settings,
            clientCertificates: (s.settings.clientCertificates ?? []).filter((c) => c.id !== id),
          },
        })),

      upsertHostCaCert: (entry) =>
        set((s) => {
          const list = s.settings.caCertificates ?? [];
          const idx = list.findIndex((c) => c.id === entry.id);
          const next =
            idx >= 0 ? list.map((c) => (c.id === entry.id ? entry : c)) : [...list, entry];
          return { settings: { ...s.settings, caCertificates: next } };
        }),

      removeHostCaCert: (id) =>
        set((s) => ({
          settings: {
            ...s.settings,
            caCertificates: (s.settings.caCertificates ?? []).filter((c) => c.id !== id),
          },
        })),
    }),
    createPersistedStore<SettingsState>({
      store: 'settings',
      persistName: 'app-settings-storage',
      version: SETTINGS_STORE_VERSION,
      steps: settingsMigrationSteps,
      // Runs on every rehydrate, after the steps when the version changed:
      // validate field-wise (corrupt/invalid scalars fall back to the defaults,
      // valid ones are kept, missing fields are backfilled) and drop web key
      // material. Never throws — a non-object row yields current state.
      merge: (persistedState, currentState) => {
        if (typeof persistedState !== 'object' || persistedState === null) return currentState;
        const persisted = persistedState as Partial<SettingsState>;
        const validated = validatePersistedSettings(persisted.settings, defaultSettings);
        return {
          ...currentState,
          ...persisted,
          settings: rewriteAfterHydrate.scrub(validated, scrubForPlatform),
        };
      },
      // Belt and braces: whatever reaches the store, web never writes key material.
      // Data fields only: actions are not persisted.
      partialize: (state) => ({ settings: scrubForPlatform(state.settings) }),
      onRehydrate: (state) => {
        if (state) {
          console.debug('Settings store rehydrated from Dexie successfully');
          rewriteAfterHydrate.onHydrated(useSettingsStore);
        }
      },
    })
  )
);
