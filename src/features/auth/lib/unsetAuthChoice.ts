import { isNoAuth } from '@shared/auth/inheritance';
import {
  hasUnsupportedPostmanAuth,
  postmanBlockedReasonFor,
} from '@shared/collections/postman/auth-guard';
import type { AuthConfig, Collection } from '@/types';
import { type AuthPlacement, findAuthPlacement } from './authInheritance';
import { authTypeLabel } from './authTypeLabel';

/** What an unset auth can mean where something is above to inherit: that, or no auth at all. */
export interface UnsetAuthChoice {
  /** What is chosen while the type is `none`; undefined when an import left an auth Restura lacks. */
  selected: 'inherit' | 'no-auth' | undefined;
  /** Label of the inherit option; absent when there is nothing to inherit from. */
  inheritLabel?: string;
  /** Inheriting must be written down, because the saved item says otherwise. */
  pinInherit: boolean;
}

/** `auth` switched to one of the two meanings of an unset auth. */
export function withUnsetAuth(
  auth: AuthConfig,
  meaning: 'inherit' | 'no-auth',
  pinInherit: boolean
): AuthConfig {
  const { inherit: _previous, ...rest } = auth;
  if (meaning === 'no-auth') return { ...rest, type: 'none', inherit: false };
  return { ...rest, type: 'none', ...(pinInherit ? { inherit: true } : {}) };
}

/** `auth` switched to another type; what an unset auth meant goes with it. */
export function withAuthType(auth: AuthConfig, type: AuthConfig['type']): AuthConfig {
  const { inherit: _previous, ...rest } = auth;
  return { ...rest, type };
}

function inheritLabel({ above, noAuthFolder }: AuthPlacement): string {
  if (above) return `Inherit (${authTypeLabel(above.auth.type)})`;
  return noAuthFolder === undefined ? 'Inherit' : 'Inherit (No Auth)';
}

/**
 * The choice for a request, or `undefined` when a plain "No Auth" says it all:
 * it is not in a collection, or nothing is above it and nothing was imported.
 */
export function unsetAuthChoiceFor(
  collections: readonly Collection[],
  requestId: string,
  auth: AuthConfig
): UnsetAuthChoice | undefined {
  for (const collection of collections) {
    const placement = findAuthPlacement(collection, requestId, auth);
    if (!placement) continue;
    const { item, above, noAuthFolder, noAuth } = placement;
    const unsupported = hasUnsupportedPostmanAuth(item) !== undefined;
    const pinInherit = unsupported || isNoAuth(item, { type: 'none' });
    const refused = postmanBlockedReasonFor(collection, requestId, 'Restura', { type: 'none' });
    if (!above && noAuthFolder === undefined && !refused && !pinInherit && !noAuth)
      return undefined;
    const selected = noAuth ? 'no-auth' : unsupported && !auth.inherit ? undefined : 'inherit';
    return { selected, inheritLabel: inheritLabel(placement), pinInherit };
  }
  return undefined;
}
