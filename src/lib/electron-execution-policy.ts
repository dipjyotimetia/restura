import { protocolSecretValueSchema } from '@shared/protocol/secret-value-schema';
import { isElectron } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AppSettings, ProxyConfig } from '@/types';

export type ExecutionPolicySyncState =
  'unavailable' | 'waiting-for-hydration' | 'syncing' | 'retrying' | 'acknowledged';

interface ExecutionPolicy {
  security: { allowLocalhost: boolean; allowPrivateIPs: boolean };
  proxy: {
    enabled: boolean;
    type: ProxyConfig['type'];
    pacUrl?: string;
    host: string;
    port: number;
    bypassList: string[];
    auth?: ProxyConfig['auth'];
  };
  timeout: number;
  tls: {
    verifySsl: boolean;
    serverCipherOrder: boolean;
    minTlsVersion?: AppSettings['minTlsVersion'];
    cipherSuites?: string;
  };
  certificates: {
    clientCert?: AppSettings['clientCert'];
    caCert?: AppSettings['caCert'];
    clientCertificates: NonNullable<AppSettings['clientCertificates']>;
    caCertificates: NonNullable<AppSettings['caCertificates']>;
  };
}

const RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 5_000;
const defaultProxy: ExecutionPolicy['proxy'] = {
  enabled: false,
  type: 'http',
  host: '',
  port: 8080,
  bypassList: [],
};

let syncState: ExecutionPolicySyncState = 'unavailable';
let initialization: Promise<void> | undefined;
let pendingPolicy: ExecutionPolicy | undefined;
let deliveryInFlight = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let consecutiveFailures = 0;

export function getExecutionPolicySyncState(): ExecutionPolicySyncState {
  return syncState;
}

// Caps of main's `ExecutionPolicySchema` (electron/main/ipc/validators/core.ts).
// A value over one is dropped here — never truncated, which would change a
// host or corrupt key material — so one over-long row cannot make main reject
// the whole policy.
const MAX_HOST_LEN = 253;
const MAX_BYPASS_ENTRIES = 100;
const MAX_PROXY_USERNAME_LEN = 256;
const MAX_PAC_URL_LEN = 2048;
const MAX_CERT_ID_LEN = 128;
const MAX_CERT_ROWS = 100;
const MAX_CERT_MATERIAL_LEN = 1024 * 1024;
const MAX_CIPHER_SUITES_LEN = 16 * 1024;

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Non-empty certificate material within main's size cap. */
function material(value: string | undefined): string | undefined {
  const v = nonEmpty(value);
  return v !== undefined && v.length <= MAX_CERT_MATERIAL_LEN ? v : undefined;
}

function isValidSecret(value: unknown): boolean {
  return protocolSecretValueSchema.safeParse(value).success;
}

function validCertId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_CERT_ID_LEN;
}

/** A trimmed host main accepts (1..253 chars), else undefined. */
function validHost(value: unknown): string | undefined {
  const host = typeof value === 'string' ? value.trim() : '';
  return host.length > 0 && host.length <= MAX_HOST_LEN ? host : undefined;
}

/** Proxy credentials main accepts, else undefined (the proxy then answers 407). */
function sanitizeProxyAuth(auth: ProxyConfig['auth']): ProxyConfig['auth'] | undefined {
  if (!auth || typeof auth.username !== 'string') return undefined;
  if (auth.username.length > MAX_PROXY_USERNAME_LEN || !isValidSecret(auth.password)) {
    return undefined;
  }
  return {
    username: auth.username,
    password: auth.password,
    ...(auth.scheme ? { scheme: auth.scheme } : {}),
  };
}

/**
 * Normalise a client cert to what main's `ExecutionClientCertSchema` accepts:
 * empty material strings are dropped and incomplete certs (a half-filled
 * Settings row) yield undefined rather than an IPC payload main rejects.
 */
function sanitizeClientCert(
  cert: AppSettings['clientCert'] | undefined
): AppSettings['clientCert'] | undefined {
  if (!cert) return undefined;
  // Material over main's cap counts as missing, so the cert is dropped whole.
  const pfx = material(cert.pfx);
  const pem = material(cert.cert);
  const key = material(cert.key);
  if (cert.passphrase !== undefined && !isValidSecret(cert.passphrase)) return undefined;
  if (cert.format === 'pfx' && !pfx) return undefined;
  if (cert.format === 'pem' && (!pem || !key)) return undefined;
  if (cert.format !== 'pfx' && cert.format !== 'pem') return undefined;
  return {
    format: cert.format,
    ...(pfx ? { pfx } : {}),
    ...(pem ? { cert: pem } : {}),
    ...(key ? { key } : {}),
    ...(cert.passphrase !== undefined ? { passphrase: cert.passphrase } : {}),
  };
}

/**
 * Mirror the raw Settings execution subset into a payload that satisfies the
 * main-process `ExecutionPolicySchema` exactly. The Settings UI routinely
 * holds in-progress states (proxy enabled before a host is typed, a blank
 * per-host cert row); sending those verbatim makes main reject the whole
 * policy, so every desktop send then fails closed. Incomplete pieces are
 * treated as "not configured", matching `buildDesktopTransportConfig`.
 */
function readExecutionPolicy(settings = useSettingsStore.getState().settings): ExecutionPolicy {
  const proxy = settings.proxy ?? defaultProxy;
  const host = validHost(proxy.host) ?? '';
  const portValid = isValidPort(proxy.port);
  const proxyAuth = sanitizeProxyAuth(proxy.auth);
  const pacUrl = proxy.pacUrl?.trim() ?? '';
  const pacValid = /^https?:\/\/[^/]/i.test(pacUrl) && pacUrl.length <= MAX_PAC_URL_LEN;
  // Main refuses requests for a PAC proxy without an address; off would go direct.
  const automatic = proxy.type === 'system' || proxy.type === 'pac';
  const complete = automatic || (host !== '' && portValid);
  const nextProxy: ExecutionPolicy['proxy'] = {
    enabled: proxy.enabled === true && proxy.type !== 'none' && complete,
    type: proxy.type,
    ...(proxy.type === 'pac' && pacValid ? { pacUrl } : {}),
    host,
    port: portValid ? proxy.port : defaultProxy.port,
    bypassList: (proxy.bypassList ?? [])
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter((entry) => entry.length > 0 && entry.length <= MAX_HOST_LEN)
      .slice(0, MAX_BYPASS_ENTRIES),
    ...(proxyAuth ? { auth: proxyAuth } : {}),
  };

  const clientCert = sanitizeClientCert(settings.clientCert);
  const caPem = material(settings.caCert?.pem);

  const clientCertificates: ExecutionPolicy['certificates']['clientCertificates'] = [];
  for (const entry of settings.clientCertificates ?? []) {
    const entryHost = validHost(entry.host);
    const cert = sanitizeClientCert(entry.cert);
    if (!validCertId(entry.id) || !entryHost || !cert) continue;
    clientCertificates.push({
      id: entry.id,
      host: entryHost,
      ...(isValidPort(entry.port) ? { port: entry.port } : {}),
      cert,
    });
  }

  const caCertificates: ExecutionPolicy['certificates']['caCertificates'] = [];
  for (const entry of settings.caCertificates ?? []) {
    const entryHost = validHost(entry.host);
    const pem = material(entry.pem);
    if (!validCertId(entry.id) || !entryHost || !pem) continue;
    caCertificates.push({
      id: entry.id,
      host: entryHost,
      ...(isValidPort(entry.port) ? { port: entry.port } : {}),
      pem,
    });
  }

  return {
    security: {
      allowLocalhost: settings.allowLocalhost ?? true,
      allowPrivateIPs: settings.allowPrivateIPs === true,
    },
    proxy: nextProxy,
    timeout: settings.defaultTimeout,
    tls: {
      verifySsl: settings.verifySsl,
      serverCipherOrder: settings.serverCipherOrder === true,
      ...(settings.minTlsVersion ? { minTlsVersion: settings.minTlsVersion } : {}),
      ...(settings.cipherSuites && settings.cipherSuites.length <= MAX_CIPHER_SUITES_LEN
        ? { cipherSuites: settings.cipherSuites }
        : {}),
    },
    certificates: {
      ...(clientCert ? { clientCert } : {}),
      ...(caPem ? { caCert: { pem: caPem } } : {}),
      clientCertificates: clientCertificates.slice(0, MAX_CERT_ROWS),
      caCertificates: caCertificates.slice(0, MAX_CERT_ROWS),
    },
  };
}

function policiesEqual(left: ExecutionPolicy, right: ExecutionPolicy): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function flushPendingPolicy(): Promise<void> {
  if (deliveryInFlight || !pendingPolicy) return;

  deliveryInFlight = true;
  const policy = pendingPolicy;
  pendingPolicy = undefined;
  syncState = 'syncing';

  try {
    const setExecutionPolicy = window.electron?.security?.setExecutionPolicy;
    if (!setExecutionPolicy) {
      throw new Error('Electron execution-policy IPC is unavailable');
    }
    await setExecutionPolicy(policy);
    consecutiveFailures = 0;
    syncState = pendingPolicy ? 'syncing' : 'acknowledged';
  } catch {
    // A newer snapshot queued while this delivery was in flight supersedes
    // the one that just failed — never resurrect the stale policy over it.
    pendingPolicy = pendingPolicy ?? policy;
    syncState = 'retrying';
    const delay = Math.min(RETRY_DELAY_MS * 2 ** consecutiveFailures, MAX_RETRY_DELAY_MS);
    consecutiveFailures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void flushPendingPolicy();
    }, delay);
  } finally {
    deliveryInFlight = false;
  }

  if (pendingPolicy && !retryTimer) {
    await flushPendingPolicy();
  }
}

function queuePolicy(policy: ExecutionPolicy): Promise<void> {
  pendingPolicy = policy;
  if (retryTimer) return Promise.resolve();
  return flushPendingPolicy();
}

async function waitForSettingsHydration(): Promise<void> {
  if (useSettingsStore.persist.hasHydrated()) return;

  syncState = 'waiting-for-hydration';
  await new Promise<void>((resolve) => {
    const unsubscribe = useSettingsStore.persist.onFinishHydration(() => {
      unsubscribe();
      resolve();
    });
    void useSettingsStore.persist.rehydrate();
  });
}

/**
 * Synchronize the complete execution policy only after persisted settings are
 * hydrated. Main acknowledges each accepted policy; rejected delivery is
 * retried automatically so outbound adapters can eventually enforce it.
 */
export function initExecutionPolicySync(): Promise<void> {
  if (!isElectron()) {
    syncState = 'unavailable';
    return Promise.resolve();
  }
  if (initialization) return initialization;

  initialization = (async () => {
    await waitForSettingsHydration();
    let lastPolicy = readExecutionPolicy();
    useSettingsStore.subscribe((state) => {
      const next = readExecutionPolicy(state.settings);
      if (!policiesEqual(next, lastPolicy)) {
        lastPolicy = next;
        void queuePolicy(next);
      }
    });
    await queuePolicy(lastPolicy);
  })();
  return initialization;
}
