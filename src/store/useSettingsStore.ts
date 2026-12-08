import { isSecretHandle, type SecretValue, unwrapSecret } from '@shared/secrets/secret-ref';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isCapableHere } from '@/lib/shared/capabilities';
import { dexieStorageAdapters } from '@/lib/shared/dexie-storage';
import { holdNewerRow } from '@/lib/shared/persistence/newerVersionGuard';
import { isElectron } from '@/lib/shared/platform';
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
import { DEFAULT_AUTO_UPDATE_SETTINGS, DEFAULT_JUDGE_SETTINGS } from '@/types';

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
  updateProxyAuth: (updates: Partial<{ username: string; password: SecretValue }>) => void;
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
  // clientCert and caCert intentionally omitted (optional under EOPT)
};

/**
 * A client certificate without its private material: the PEM private `key`,
 * the `.p12`/`.pfx` bundle (which contains the key) and an inline passphrase.
 * A keychain-handle passphrase is kept (it is not plaintext, ADR-0007).
 */
export function withoutClientCertKeyMaterial(cert: ClientCert): ClientCert {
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
  return isCapableHere('http.mtls', isElectron());
}

/** Settings with every client certificate's private material removed (web). */
export function scrubClientCertKeyMaterial(settings: AppSettings): AppSettings {
  if (!settings || typeof settings !== 'object') return settings;
  let next = settings;
  if (settings.clientCert && typeof settings.clientCert === 'object') {
    next = { ...next, clientCert: withoutClientCertKeyMaterial(settings.clientCert) };
  }
  if (Array.isArray(settings.clientCertificates)) {
    next = {
      ...next,
      clientCertificates: settings.clientCertificates.map((entry) =>
        entry?.cert && typeof entry.cert === 'object'
          ? { ...entry, cert: withoutClientCertKeyMaterial(entry.cert) }
          : entry
      ),
    };
  }
  return next;
}

/** True when some client certificate in `settings` still holds private material. */
export function settingsHoldClientCertKeyMaterial(settings: AppSettings): boolean {
  if (!settings || typeof settings !== 'object') return false;
  const holds = (cert: ClientCert | undefined) =>
    !!cert &&
    typeof cert === 'object' &&
    Object.keys(withoutClientCertKeyMaterial(cert)).length !== Object.keys(cert).length;
  return (
    holds(settings.clientCert) ||
    (Array.isArray(settings.clientCertificates) &&
      settings.clientCertificates.some((entry) => holds(entry?.cert)))
  );
}

/**
 * `merge` only scrubs memory: a same-version row (e.g. a restored backup) would
 * keep plaintext on disk until the next write. Set by `merge` when it removed
 * key material; `onRehydrateStorage` then writes the scrubbed state once.
 */
let rewriteAfterHydrate = false;

function scrubForPlatform(settings: AppSettings): AppSettings {
  return clientCertKeyMaterialAllowed() ? settings : scrubClientCertKeyMaterial(settings);
}

function certForPlatform(cert: ClientCert): ClientCert {
  return clientCertKeyMaterialAllowed() ? cert : withoutClientCertKeyMaterial(cert);
}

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

      resetSettings: () => set({ settings: defaultSettings }),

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
          if (!next.username && !unwrapSecret(next.password)) {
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
    {
      name: 'app-settings-storage',
      // v4: default request/response layout flipped to horizontal; v5: client-cert
      // private key / pfx / inline passphrase removed from web-persisted settings.
      version: 5,
      storage: dexieStorageAdapters.settings(),
      migrate: (persistedState, version) => {
        if (holdNewerRow('settings', 'app-settings-storage', version, 5)) {
          return persistedState as SettingsState;
        }
        let resolved = persistedState as SettingsState;
        // v3→v4: the default layout changed from vertical to horizontal. v3
        // persisted a concrete 'vertical' default, so a deliberate vertical
        // choice is indistinguishable from the old default — this one-time flip
        // therefore resets ALL vertical users to horizontal. Acceptable for a
        // cosmetic, toggle-reversible setting; anyone who wants vertical back
        // re-picks it via the response-header toggle / settings.
        // Only stores from before v4 get it: a later version bump must not
        // undo a vertical layout chosen since.
        if (version < 4 && resolved?.settings?.layoutOrientation === 'vertical') {
          resolved = {
            ...resolved,
            settings: { ...resolved.settings, layoutOrientation: 'horizontal' },
          };
        }
        // Validate the persisted settings blob, coercing corrupt/invalid scalars
        // back to sane values and backfilling missing fields from the defaults.
        // Never throws — a non-object blob yields the defaults untouched.
        if (resolved && typeof resolved === 'object') {
          resolved = {
            ...resolved,
            settings: scrubForPlatform(
              validatePersistedSettings(resolved.settings, defaultSettings)
            ),
          };
        }
        return resolved;
      },
      // zustand only calls `migrate` on a version change, so a corrupt blob at
      // the current version reaches the store through `merge` alone. Validate
      // here on every rehydrate (field-wise: invalid scalars fall back to the
      // defaults, valid ones are kept). Idempotent after `migrate`.
      merge: (persistedState, currentState) => {
        if (typeof persistedState !== 'object' || persistedState === null) return currentState;
        const persisted = persistedState as Partial<SettingsState>;
        const validated = validatePersistedSettings(persisted.settings, defaultSettings);
        if (!clientCertKeyMaterialAllowed() && settingsHoldClientCertKeyMaterial(validated)) {
          rewriteAfterHydrate = true;
        }
        return {
          ...currentState,
          ...persisted,
          settings: scrubForPlatform(validated),
        };
      },
      // Belt and braces: whatever reaches the store, web never writes key material.
      // Data fields only: actions are not persisted.
      partialize: (state) => ({ settings: scrubForPlatform(state.settings) }),
      onRehydrateStorage: () => (state, error) => {
        if (error) {
          console.error('Settings store rehydration failed:', error);
        }
        if (state) {
          console.debug('Settings store rehydrated from Dexie successfully');
          if (rewriteAfterHydrate) {
            rewriteAfterHydrate = false;
            // A no-op update still runs persist's write of the scrubbed state.
            useSettingsStore.setState((current) => current);
          }
        }
      },
    }
  )
);
