import * as tls from 'node:tls';

/**
 * Post-quantum hybrid key exchange for every Electron-main outbound TLS path.
 *
 * Electron 45's embedded Node (BoringSSL) and Node 24 on OpenSSL >= 3.5 (the
 * CLI) both already offer X25519MLKEM768 by default (verified 2026-12 with a
 * server restricted to that group). Electron main pins the list explicitly
 * anyway, so a future runtime whose defaults drop or reorder the hybrid group
 * cannot silently downgrade desktop traffic to classical-only key exchange.
 *
 * `ecdhCurve` on `tls.connect` / `createSecureContext` maps to the TLS
 * supported-groups list. We put the hybrid first and keep the classical
 * groups after it so servers without ML-KEM still handshake (no downgrade
 * failure). The list is feature-detected once: if the runtime rejects the
 * hybrid name we return `undefined` and leave the runtime defaults untouched,
 * so we can never produce a list that breaks handshakes.
 *
 * Known gap: none of the paths below use `@grpc/grpc-js` channel credentials;
 * gRPC runs through connect-node over Node http2 (`grpc-connect.ts`), whose
 * `nodeOptions` are plain `tls.connect` options, so `ecdhCurve` applies there.
 * A grpc-js `createSsl` path would have no ecdhCurve hook (it only accepts
 * ca/key/cert + verifyOptions) and would need `channelOptions`/a custom
 * secure context; none exists in this repo today.
 *
 * A user-requested `minTlsVersion` below 1.3 is fine: TLS 1.2 simply never
 * negotiates ML-KEM and falls back to the classical groups in the list.
 */

const HYBRID_GROUP = 'X25519MLKEM768';
const CLASSICAL_GROUPS = 'X25519:P-256:P-384';

/** Spellings tried in order (OpenSSL / BoringSSL naming differs across builds). */
const HYBRID_NAME_VARIANTS = [HYBRID_GROUP, 'x25519_mlkem768'] as const;

/** Returns true when the runtime accepts `ecdhCurve` as a groups list. */
export type EcdhCurveProbe = (ecdhCurve: string) => boolean;

export const defaultEcdhCurveProbe: EcdhCurveProbe = (ecdhCurve) => {
  try {
    tls.createSecureContext({ ecdhCurve });
    return true;
  } catch {
    return false;
  }
};

/**
 * Compute the preferred `ecdhCurve` with hybrid PQ first, or `undefined` when
 * the runtime does not support any hybrid spelling. Pure given the probe.
 */
export function computePreferredEcdhCurve(
  probe: EcdhCurveProbe = defaultEcdhCurveProbe
): string | undefined {
  for (const name of HYBRID_NAME_VARIANTS) {
    const candidate = `${name}:${CLASSICAL_GROUPS}`;
    if (probe(candidate)) return candidate;
  }
  return undefined;
}

let cached: { value: string | undefined } | undefined;

/** Preferred `ecdhCurve` (hybrid PQ first) or `undefined` to keep runtime defaults. Computed once. */
export function getPreferredEcdhCurve(): string | undefined {
  cached ??= { value: computePreferredEcdhCurve() };
  return cached.value;
}

/** Spread into any `tls.connect` / undici `connect` / `https.Agent` options. */
export function tlsGroupOptions(): { ecdhCurve?: string } {
  const ecdhCurve = getPreferredEcdhCurve();
  return ecdhCurve ? { ecdhCurve } : {};
}

export interface PqHybridDiagnostics {
  available: boolean;
  /** The groups list applied to outbound connections, if any. */
  ecdhCurve: string | undefined;
}

/**
 * Diagnostics: whether hybrid PQ key exchange is offered by this runtime.
 * Pass a list to describe it, `null` for "none", or omit to use the detected one.
 */
export function describePqHybridSupport(curve?: string | null): PqHybridDiagnostics {
  const ecdhCurve = curve === undefined ? getPreferredEcdhCurve() : (curve ?? undefined);
  return {
    available: ecdhCurve !== undefined && ecdhCurve.split(':').includes(HYBRID_GROUP),
    ecdhCurve,
  };
}

/** Test hook: forget the memoized detection result. */
export function resetPreferredEcdhCurveCache(): void {
  cached = undefined;
}
