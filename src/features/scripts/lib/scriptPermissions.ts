/**
 * Per-collection script permissions: what a collection's scripts may reach
 * beyond their own request.
 *
 * Scripts arrive with imported Postman / OpenCollection files, share links and
 * synced folders, so the powers that reach the user's other secrets are off
 * until the user turns them on for that collection (Collection settings >
 * Scripts):
 *  - `rs.vault` / `pm.vault`: off by default. A blocked call rejects with a
 *    message naming the setting.
 *  - `pm.cookies.jar()`: by default only the current request's host. Another
 *    host's cookies throw (or go to the jar callback) with a message naming the
 *    setting. `pm.cookies.get/has/toJSON` (current request only) are unchanged.
 *
 * `pm.sendRequest` stays on: it reaches the vault and the jar only through
 * these same gated bridges.
 *
 * The settings live in local app settings keyed by collection id, never on the
 * collection, so a collection file cannot grant itself access. A request that
 * is not saved in a collection gets the defaults (everything off).
 *
 * Pure helpers (no store access) so the gating is unit-testable; the renderer
 * host reads the settings store and applies them.
 */
import { cookieDomainMatches, cookieHost } from '@shared/protocol/set-cookie';
import { normalizeCookieDomain } from '@/features/http/lib/cookieJar';
import type { CollectionScriptPermissions } from '@/types';
import type { PmCookieAdapter, PmCookieRecord, PmVaultAdapter } from './scriptExecutor';

export const VAULT_SETTING_LABEL = 'Allow vault access';
export const FULL_COOKIE_JAR_SETTING_LABEL = 'Allow access to the whole cookie jar';

/**
 * Permissions for `collectionId` from the settings map. Fails closed: anything
 * but a literal `true` (an absent, unknown or corrupt entry) is off.
 */
export function scriptPermissionsFor(
  all: Record<string, CollectionScriptPermissions> | undefined,
  collectionId: string | undefined
): CollectionScriptPermissions {
  if (!all || typeof all !== 'object' || !collectionId || !Object.hasOwn(all, collectionId)) {
    return {};
  }
  const entry: unknown = all[collectionId];
  if (!entry || typeof entry !== 'object') return {};
  const { vault, fullCookieJar } = entry as Record<string, unknown>;
  return {
    ...(vault === true ? { vault: true } : {}),
    ...(fullCookieJar === true ? { fullCookieJar: true } : {}),
  };
}

/** How to turn a setting on, for a request in a collection or one that is not. */
function howToEnable(label: string, inCollection: boolean): string {
  const where = 'Collection settings > Scripts';
  return inCollection
    ? `To allow it, turn on "${label}" in this collection's settings (${where}).`
    : 'Only requests saved in a collection can be allowed: save the request to a collection, ' +
        `then turn on "${label}" in ${where}.`;
}

export function vaultBlockedMessage(op: string, inCollection: boolean): string {
  const why = 'scripts cannot use the vault unless their collection allows it.';
  return `rs.vault.${op} is blocked: ${why} ${howToEnable(VAULT_SETTING_LABEL, inCollection)}`;
}

/** A vault adapter whose every call rejects with the "turn it on" message. */
export function blockedVaultAdapter(inCollection: boolean): PmVaultAdapter {
  return {
    async get() {
      throw new Error(vaultBlockedMessage('get', inCollection));
    },
    async set() {
      throw new Error(vaultBlockedMessage('set', inCollection));
    },
    async unset() {
      throw new Error(vaultBlockedMessage('unset', inCollection));
    },
  };
}

/** Host of `url` as the cookie jar compares it, or undefined when it does not parse. */
export function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return cookieHost(new URL(url)) || undefined;
  } catch {
    return undefined;
  }
}

/** RFC 6265 domain-match, for a domain as a cookie or a script writes it. */
function domainMatches(host: string, domain: string): boolean {
  const normalized = normalizeCookieDomain(domain);
  return normalized !== '' && cookieDomainMatches(host, normalized);
}

/** The part of the jar a script limited to its request's host can ever read. */
export function cookiesForHosts<T extends { domain: string }>(
  cookies: readonly T[],
  hosts: ReadonlyArray<string | undefined>
): T[] {
  return cookies.filter((cookie) =>
    hosts.some((host) => host !== undefined && domainMatches(host, cookie.domain))
  );
}

export function cookieJarBlockedMessage(
  target: string,
  currentHost: string | undefined,
  inCollection: boolean
): string {
  const scope = currentHost
    ? `the current request's host (${currentHost})`
    : 'the current request (its URL has no host yet)';
  const fix = howToEnable(FULL_COOKIE_JAR_SETTING_LABEL, inCollection);
  return `pm.cookies.jar() is limited to ${scope}; ${target} is outside it. ${fix}`;
}

/**
 * Limit a cookie adapter's jar operations to the current request's host.
 * `forCurrentUrl` (pm.cookies.get/has/toJSON) passes through. A jar call for
 * another host, or a cookie whose Domain the current host could not set,
 * throws with the "turn it on" message.
 */
export function scopeCookieAdapter(
  adapter: PmCookieAdapter,
  currentUrl: string | undefined,
  inCollection: boolean
): PmCookieAdapter {
  const currentHost = hostOf(currentUrl);
  const check = (url: string): void => {
    const host = hostOf(url);
    if (currentHost === undefined || host !== currentHost) {
      throw new Error(cookieJarBlockedMessage(host ?? url, currentHost, inCollection));
    }
  };
  return {
    forCurrentUrl: () => adapter.forCurrentUrl(),
    getForUrl(url) {
      check(url);
      return adapter.getForUrl(url);
    },
    add(url: string, cookie: PmCookieRecord) {
      check(url);
      if (
        cookie.domain !== undefined &&
        cookie.domain !== '' &&
        (currentHost === undefined || !domainMatches(currentHost, cookie.domain))
      ) {
        throw new Error(
          cookieJarBlockedMessage(`domain ${cookie.domain}`, currentHost, inCollection)
        );
      }
      adapter.add(url, cookie);
    },
    unset(url, name) {
      check(url);
      adapter.unset(url, name);
    },
    clear(url) {
      check(url);
      adapter.clear(url);
    },
  };
}
