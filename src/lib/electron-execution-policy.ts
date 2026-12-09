import { isElectron } from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AppSettings, ProxyConfig } from '@/types';

export type ExecutionPolicySyncState =
  | 'unavailable'
  | 'waiting-for-hydration'
  | 'syncing'
  | 'retrying'
  | 'acknowledged';

interface ExecutionPolicy {
  security: { allowLocalhost: boolean; allowPrivateIPs: boolean };
  proxy: {
    enabled: boolean;
    type: 'none' | 'http' | 'https' | 'socks4' | 'socks5';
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

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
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
  const pfx = nonEmpty(cert.pfx);
  const pem = nonEmpty(cert.cert);
  const key = nonEmpty(cert.key);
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
  const host = typeof proxy.host === 'string' ? proxy.host.trim() : '';
  const portValid = isValidPort(proxy.port);
  const nextProxy: ExecutionPolicy['proxy'] = {
    enabled: proxy.enabled === true && proxy.type !== 'none' && host !== '' && portValid,
    type: proxy.type,
    host,
    port: portValid ? proxy.port : defaultProxy.port,
    bypassList: (proxy.bypassList ?? [])
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
    ...(proxy.auth ? { auth: { ...proxy.auth } } : {}),
  };

  const clientCert = sanitizeClientCert(settings.clientCert);
  const caPem = nonEmpty(settings.caCert?.pem);

  const clientCertificates: ExecutionPolicy['certificates']['clientCertificates'] = [];
  for (const entry of settings.clientCertificates ?? []) {
    const entryHost = entry.host?.trim();
    const cert = sanitizeClientCert(entry.cert);
    if (!entry.id || !entryHost || !cert) continue;
    clientCertificates.push({
      id: entry.id,
      host: entryHost,
      ...(isValidPort(entry.port) ? { port: entry.port } : {}),
      cert,
    });
  }

  const caCertificates: ExecutionPolicy['certificates']['caCertificates'] = [];
  for (const entry of settings.caCertificates ?? []) {
    const entryHost = entry.host?.trim();
    const pem = nonEmpty(entry.pem);
    if (!entry.id || !entryHost || !pem) continue;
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
      ...(settings.cipherSuites ? { cipherSuites: settings.cipherSuites } : {}),
    },
    certificates: {
      ...(clientCert ? { clientCert } : {}),
      ...(caPem ? { caCert: { pem: caPem } } : {}),
      clientCertificates: clientCertificates.slice(0, 100),
      caCertificates: caCertificates.slice(0, 100),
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
