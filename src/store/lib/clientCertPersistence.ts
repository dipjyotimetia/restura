/**
 * Per-request client certificates (`request.settings.clientCert`) follow the
 * same rule as the workspace certificates in `useSettingsStore`: where mTLS
 * cannot run (hosted web and self-host, see the `http.mtls` capability) the
 * private key, `.pfx` bundle and inline passphrase are never written to the
 * unencrypted IndexedDB (ADR-0007). Desktop persistence is encrypted at rest
 * and passes through unchanged.
 */
import type { Collection, CollectionItem, CollectionRequest, Request } from '@/types';
import { clientCertKeyMaterialAllowed, withoutClientCertKeyMaterial } from '../useSettingsStore';

/** The request without its client certificate's private material (same object when there is none). */
export function scrubRequestClientCert<R extends CollectionRequest>(request: R): R {
  const settings = (request as { settings?: { clientCert?: unknown } } | undefined)?.settings;
  const cert = settings?.clientCert;
  if (!cert || typeof cert !== 'object') return request;
  const scrubbed = withoutClientCertKeyMaterial(
    cert as Parameters<typeof withoutClientCertKeyMaterial>[0]
  );
  if (scrubbed === cert) return request;
  return { ...request, settings: { ...settings, clientCert: scrubbed } };
}

function scrubItems(items: CollectionItem[] | undefined): CollectionItem[] | undefined {
  if (!Array.isArray(items)) return items;
  let changed = false;
  const next = items.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const request = item.request ? scrubRequestClientCert(item.request) : item.request;
    const children = scrubItems(item.items);
    if (request === item.request && children === item.items) return item;
    changed = true;
    return {
      ...item,
      ...(request !== undefined && { request }),
      ...(children !== undefined && { items: children }),
    };
  });
  return changed ? next : items;
}

/** Collections with every saved request's client-cert private material removed. */
export function scrubCollectionsClientCert(collections: Collection[]): Collection[] {
  if (!Array.isArray(collections)) return collections;
  let changed = false;
  const next = collections.map((collection) => {
    if (!collection || typeof collection !== 'object') return collection;
    const items = scrubItems(collection.items);
    if (items === collection.items) return collection;
    changed = true;
    return { ...collection, items: items ?? [] };
  });
  // Same array when nothing changed (callers detect a change by reference).
  return changed ? next : collections;
}

/** Platform gate: scrub on web/self-host, pass through on desktop. */
export function collectionsClientCertForPlatform(collections: Collection[]): Collection[] {
  return clientCertKeyMaterialAllowed() ? collections : scrubCollectionsClientCert(collections);
}

/** Platform gate for a single request (request tabs). */
export function requestClientCertForPlatform<R extends Request>(request: R): R {
  return clientCertKeyMaterialAllowed() ? request : scrubRequestClientCert(request);
}
