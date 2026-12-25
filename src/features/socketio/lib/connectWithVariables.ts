/**
 * Socket.IO connect with `{{var}}` resolution (SIO-2, SIO-4).
 *
 * The URL, namespace, engine.io path, Query-tab params, extra handshake
 * headers and the handshake auth payload (key-value or JSON mode) are resolved
 * through the shared streaming resolver at connect time and handed to the
 * manager for this live connection only. Nothing resolved is written back to
 * the persisted store, so the `{{var}}` template survives and secrets never
 * land in IndexedDB / electron-store in plaintext.
 *
 * On desktop a desktop-secret (SecretRef) token stays in the field and the
 * referenced SecretRefs go to Electron main, which substitutes them right
 * before the handshake (#890). Header names are never deferred (a secret
 * there would dodge the header denylist): such a token is sent as written and
 * flagged, as on web, where every desktop-secret token stays literal.
 */

import { parseAuthJson } from '@/features/socketio/lib/socketioAuth';
import { socketioManager } from '@/features/socketio/lib/socketioManager';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { roundedNumberNote } from '@/lib/shared/numberPrecision';
import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  parsedSecretTokenRefusal,
  pickSecretVariables,
  type ResolvedStreamingText,
  resolveStreamingText,
  type StreamingVariableScope,
} from '@/lib/shared/streaming/messageVariables';

type Resolve = (
  text: string,
  options?: { json?: boolean; defer?: boolean }
) => ResolvedStreamingText;

/** Enabled key-value rows → record, with `{{var}}` resolved in keys and values. */
function resolvePairs(
  items: ReadonlyArray<{ key: string; value: string; enabled: boolean }>,
  resolve: Resolve,
  deferKeys = true
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const it of items) {
    if (!it.enabled || !it.key.trim()) continue;
    const key = resolve(it.key.trim(), { defer: deferKeys });
    out[key.wire] = resolve(it.value).wire;
  }
  return out;
}

export function connectWithVariables(
  connectionId: string,
  scope: StreamingVariableScope = getActiveStreamingVariableScope(),
  desktop: boolean = hasCapability('socketio.secretVariables')
): { ok: true } | { ok: false; error: string } {
  const store = useSocketIOStore.getState();
  const connection = store.connections[connectionId];
  if (!connection) return { ok: false, error: 'Unknown connection' };

  const unresolved: string[] = [];
  const deferred = new Set<string>();
  let refusal: string | undefined;
  const resolve: Resolve = (text, options = {}) => {
    const deferSecrets = desktop && options.defer !== false;
    const out = resolveStreamingText(text, scope, { json: options.json === true, deferSecrets });
    unresolved.push(...out.unresolved);
    for (const name of out.secretRefs) deferred.add(name);
    refusal ??= out.refusal;
    return out;
  };
  const fail = (error: string) => {
    store.addEvent(connectionId, {
      direction: 'system',
      eventName: '<system>',
      args: [`Connection failed: ${error}`],
    });
    return { ok: false as const, error };
  };

  const url = resolve(connection.url);
  const namespace = resolve(connection.namespace ?? '');
  const path = resolve(connection.path ?? '');

  let auth: Record<string, unknown>;
  let rounded: string | null = null;
  if (connection.authMode === 'json') {
    // JSON-aware: a value inside a string literal is escaped, never injected as structure.
    const text = resolve(connection.authJson ?? '', { json: true });
    const parsed = parseAuthJson(text.wire);
    if (!parsed.ok) {
      // Parse errors quote the input — report the masked copy's error when a secret was used.
      const shown = text.usedSecret ? parseAuthJson(text.display) : parsed;
      const hint =
        text.secretRefs.length > 0
          ? '. A desktop secret variable must sit inside a JSON string'
          : '';
      return fail(`Invalid auth JSON: ${shown.ok ? 'Invalid JSON' : shown.error}${hint}`);
    }
    auth = parsed.auth;
    rounded = roundedNumberNote(text.display);
    if (text.secretRefs.length > 0) refusal ??= parsedSecretTokenRefusal(auth, text.wire, scope);
  } else {
    auth = resolvePairs(connection.auth, resolve);
  }

  const query = resolvePairs(connection.query, resolve);
  const extraHeaders = resolvePairs(connection.extraHeaders, resolve, false);

  if (refusal) return fail(refusal);

  const unique = [...new Set(unresolved)];
  for (const note of [unique.length > 0 ? formatUnresolvedWarning(unique) : null, rounded]) {
    if (!note) continue;
    store.addEvent(connectionId, { direction: 'system', eventName: '<system>', args: [note] });
  }

  socketioManager.connect(connectionId, {
    url: url.wire,
    namespace: namespace.wire,
    path: path.wire,
    auth,
    query,
    extraHeaders,
    ...(deferred.size > 0 ? { secretVariables: pickSecretVariables(scope, deferred) } : {}),
  });
  return { ok: true };
}
