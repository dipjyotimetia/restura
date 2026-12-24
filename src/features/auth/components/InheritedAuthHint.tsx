import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import { KeyRound, LockOpen, type LucideIcon, ShieldAlert } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import {
  type AuthPlacement,
  findAuthPlacement,
  type InheritedAuth,
  isConfiguredAuth,
} from '@/features/auth/lib/authInheritance';
import { authTypeLabel } from '@/features/auth/lib/authTypeLabel';
import { authScopeRequestId } from '@/features/auth/lib/savedItemRequestId';
import { type UnsetAuthChoice, unsetAuthChoiceFor } from '@/features/auth/lib/unsetAuthChoice';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig, Collection, Request } from '@/types';

type AuthedRequest = Pick<Request, 'id'> & { auth: AuthConfig };

/** `find` over the stored collections with the id auth is looked up by. Updates live. */
function useSavedAuth<T>(
  { id, auth }: AuthedRequest,
  find: (collections: readonly Collection[], requestId: string, auth: AuthConfig) => T
): T {
  const collections = useCollectionStore((s) => s.collections);
  const requestId = useRequestStore((s) => authScopeRequestId(id, s));
  return useMemo(() => find(collections, requestId, auth), [collections, requestId, auth, find]);
}

function sendBlockIn(
  collections: readonly Collection[],
  requestId: string,
  auth: AuthConfig
): string | undefined {
  for (const collection of collections) {
    const reason = postmanBlockedReasonFor(collection, requestId, 'Restura', auth);
    if (reason) return reason;
  }
  return undefined;
}

function placementIn(
  collections: readonly Collection[],
  requestId: string,
  auth: AuthConfig
): AuthPlacement | undefined {
  // A request the send guard refuses inherits nothing (#1232).
  if (isConfiguredAuth(auth) || sendBlockIn(collections, requestId, auth)) return undefined;
  for (const collection of collections) {
    const placement = findAuthPlacement(collection, requestId, auth);
    if (placement) return placement;
  }
  return undefined;
}

/** The folder/collection auth this request inherits, if it has none of its own. */
export function useInheritedAuth(request: AuthedRequest): InheritedAuth | undefined {
  const placement = useSavedAuth(request, placementIn);
  return placement?.noAuth ? undefined : placement?.above;
}

/** Why the send guard refuses this request (#1232), or `undefined`. */
export function usePostmanSendBlock(request: AuthedRequest): string | undefined {
  return useSavedAuth(request, sendBlockIn);
}

/** "Inherit" or "No Auth", where a request can mean either. */
export function useUnsetAuthChoice(request: AuthedRequest): UnsetAuthChoice | undefined {
  return useSavedAuth(request, unsetAuthChoiceFor);
}

function Hint({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-2 rounded-sp-card border border-sp-line bg-sp-active px-3 py-2 text-xs text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0 text-sp-accent" />
      <span>{children}</span>
    </div>
  );
}

const Strong = ({ children }: { children: ReactNode }) => (
  <span className="font-medium text-foreground">{children}</span>
);

/**
 * Passive hint shown in a request's Auth tab when the request has no auth of
 * its own: which folder or collection auth goes out with it, or that "No Auth"
 * keeps that auth away. Neither is visible anywhere else before sending.
 */
export function InheritedAuthHint({ request }: { request: AuthedRequest }) {
  const placement = useSavedAuth(request, placementIn);
  const blocked = usePostmanSendBlock(request);

  if (blocked) {
    return (
      <div
        role="alert"
        className="mb-3 flex items-center gap-2 rounded-sp-card border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-muted-foreground"
      >
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-destructive" />
        <span>Not sent: {blocked.replace(/^not sent: /, '')}</span>
      </div>
    );
  }
  if (!placement) return null;
  const { above, noAuth, noAuthFolder } = placement;
  if (noAuth) {
    return above ? (
      <Hint icon={LockOpen}>
        Sent with <Strong>no auth</Strong>. It does not inherit the{' '}
        <Strong>{authTypeLabel(above.auth.type)}</Strong> auth of{' '}
        <Strong>“{above.sourceName}”</Strong>.
      </Hint>
    ) : null;
  }
  if (noAuthFolder !== undefined) {
    return (
      <Hint icon={LockOpen}>
        Sent with <Strong>no auth</Strong>: the folder <Strong>“{noAuthFolder}”</Strong> is set to
        No Auth, so nothing above it is inherited.
      </Hint>
    );
  }
  if (!above) return null;
  return (
    <Hint icon={KeyRound}>
      Inherits <Strong>{authTypeLabel(above.auth.type)}</Strong> auth from{' '}
      <Strong>“{above.sourceName}”</Strong> — sent with this request unless you configure auth below
      or choose No Auth.
    </Hint>
  );
}
