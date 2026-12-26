'use client';

import { type AuthProtocol, authTypeGroups } from '@shared/protocol/auth-capabilities';
import type * as React from 'react';
import { cn } from '@/lib/shared/utils';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig } from '@/types';
import type { UnsetAuthChoice } from '../lib/unsetAuthChoice';
import AuthConfiguration from './AuthConfig';
import { type AuthTypeGroup, AuthTypePicker } from './AuthTypePicker';
import type { IssuedTokenWriter } from './editors/types';
import { InheritedAuthHint, useInheritedAuth, useUnsetAuthChoice } from './InheritedAuthHint';
import { UnsupportedAuthNotice } from './UnsupportedAuthNotice';

export interface AuthTabProps {
  request: { id: string; auth: AuthConfig };
  onChange: (auth: AuthConfig) => void;
  /**
   * The protocol this request is sent over (#894). The picker offers only the
   * types its row of the auth capability table applies, and an own or
   * inherited type it can't apply gets a warning. Defaults to `http`.
   */
  protocol?: AuthProtocol;
  /** Picker groups, overriding the ones derived from `protocol`. */
  groups?: ReadonlyArray<AuthTypeGroup>;
  /** Accessible name of the type picker. */
  ariaLabel?: string;
  /** Protocol notices shown above the inherited-auth hint (e.g. unsupported auth). */
  notices?: React.ReactNode;
  /** Show the folder / collection inherited-auth hint. Default true. */
  showInheritedHint?: boolean;
  /** "Inherit" / "No Auth", for a folder; a request's is looked up by its id. */
  unset?: UnsetAuthChoice;
  /**
   * Where an OAuth 2.0 token lands when it arrives. Defaults to the request tab
   * holding `request.id`; an editor whose auth lives elsewhere (a WebSocket
   * connection) passes its own writer.
   */
  bindTokenTarget?: () => IssuedTokenWriter | undefined;
  className?: string;
}

/**
 * Pins an OAuth 2.0 token flow to the tab that holds `requestId` when it starts
 * (the active one when several do). The token is merged into that tab's auth as
 * it is when the token arrives, never into whichever tab is active by then, and
 * is dropped when the tab was closed or now holds another request. Undefined
 * when no tab holds the request, so the editor falls back to `onChange`.
 */
export function bindRequestTokenTarget(requestId: string): IssuedTokenWriter | undefined {
  const { tabs, activeTabId } = useRequestStore.getState();
  const origin =
    tabs.find((tab) => tab.id === activeTabId && tab.request.id === requestId) ??
    tabs.find((tab) => tab.request.id === requestId);
  if (!origin) return undefined;
  const originTabId = origin.id;
  return (apply) => {
    const store = useRequestStore.getState();
    const tab = store.tabs.find((candidate) => candidate.id === originTabId);
    if (!tab || tab.request.id !== requestId) return;
    const next = apply(tab.request.auth);
    if (next) store.updateRequestForTab(originTabId, { auth: next });
  };
}

/**
 * The one Auth tab every request editor renders: the type picker on the left,
 * then the inherited-auth hint and the selected type's configuration. Keeps
 * HTTP, GraphQL, gRPC, SSE and WebSocket in lockstep instead of each composing its own.
 */
export function AuthTab({
  request,
  onChange,
  protocol = 'http',
  groups = authTypeGroups(protocol),
  ariaLabel = 'Authentication type',
  notices,
  showInheritedHint = true,
  unset,
  bindTokenTarget,
  className,
}: AuthTabProps) {
  const requestUnset = useUnsetAuthChoice(request);
  // The hint names the auth that goes out: "No authentication" under it would be wrong.
  const inheritsAuth = Boolean(useInheritedAuth(request)) && showInheritedHint;
  return (
    <div
      className={cn(
        'grid grid-cols-[150px_1fr] min-h-full max-sm:grid-cols-1 max-sm:grid-rows-[auto_1fr]',
        className
      )}
    >
      <div className="border-r border-sp-line p-1.5 overflow-y-auto max-sm:border-r-0 max-sm:border-b">
        <AuthTypePicker
          request={request}
          groups={groups}
          onChange={onChange}
          ariaLabel={ariaLabel}
          unset={unset ?? requestUnset}
        />
      </div>
      <div className="p-4 max-sm:p-3 space-y-3 min-w-0 overflow-auto">
        {notices}
        {protocol !== 'http' && <UnsupportedAuthNotice protocol={protocol} request={request} />}
        {showInheritedHint && <InheritedAuthHint request={request} />}
        {/* Keyed per request: switching tab unmounts the editor, which aborts a
            running OAuth 2.0 flow instead of carrying it to the next request. */}
        {!(inheritsAuth && request.auth.type === 'none') && (
          <AuthConfiguration
            key={request.id}
            auth={request.auth}
            // A request says where its auth comes from in the hint above.
            inherited={unset?.selected === 'inherit'}
            onChange={onChange}
            bindTokenTarget={bindTokenTarget ?? (() => bindRequestTokenTarget(request.id))}
          />
        )}
      </div>
    </div>
  );
}
