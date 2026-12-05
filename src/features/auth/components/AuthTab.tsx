'use client';

import type * as React from 'react';
import { cn } from '@/lib/shared/utils';
import type { AuthConfig } from '@/types';
import AuthConfiguration from './AuthConfig';
import { type AuthTypeGroup, AuthTypePicker } from './AuthTypePicker';
import { InheritedAuthHint } from './InheritedAuthHint';

/** Every auth type the HTTP request path can sign (HTTP, GraphQL over HTTP). */
export const HTTP_AUTH_GROUPS: ReadonlyArray<AuthTypeGroup> = [
  {
    label: 'Common',
    options: [
      { value: 'none', label: 'No Auth' },
      { value: 'bearer', label: 'Bearer' },
      { value: 'basic', label: 'Basic' },
      { value: 'api-key', label: 'API Key' },
    ],
  },
  {
    label: 'OAuth',
    options: [
      { value: 'oauth2', label: 'OAuth 2.0' },
      { value: 'oauth1', label: 'OAuth 1.0' },
    ],
  },
  {
    label: 'Enterprise',
    options: [
      { value: 'aws-signature', label: 'AWS Sig v4' },
      { value: 'digest', label: 'Digest' },
      { value: 'ntlm', label: 'NTLM' },
      { value: 'wsse', label: 'WSSE' },
    ],
  },
];

/**
 * Header-only auth types: what transports that cannot sign at the wire (gRPC
 * metadata, SSE) can apply. Sign-at-wire types are refused there.
 */
export const HEADER_AUTH_GROUPS: ReadonlyArray<AuthTypeGroup> = [
  {
    label: 'Common',
    options: [
      { value: 'none', label: 'No Auth' },
      { value: 'bearer', label: 'Bearer' },
      { value: 'basic', label: 'Basic' },
      { value: 'api-key', label: 'API Key' },
    ],
  },
  { label: 'OAuth', options: [{ value: 'oauth2', label: 'OAuth 2.0' }] },
];

export interface AuthTabProps {
  request: { id: string; auth: AuthConfig };
  onChange: (auth: AuthConfig) => void;
  /** Auth types the protocol can apply. Defaults to every HTTP type. */
  groups?: ReadonlyArray<AuthTypeGroup>;
  /** Accessible name of the type picker. */
  ariaLabel?: string;
  /** Protocol notices shown above the inherited-auth hint (e.g. unsupported auth). */
  notices?: React.ReactNode;
  /** Show the folder / collection inherited-auth hint. Default true. */
  showInheritedHint?: boolean;
  className?: string;
}

/**
 * The one Auth tab every request editor renders: the type picker on the left,
 * then the inherited-auth hint and the selected type's configuration. Keeps
 * HTTP, GraphQL, gRPC and SSE in lockstep instead of each composing its own.
 */
export function AuthTab({
  request,
  onChange,
  groups = HTTP_AUTH_GROUPS,
  ariaLabel = 'Authentication type',
  notices,
  showInheritedHint = true,
  className,
}: AuthTabProps) {
  return (
    <div className={cn('grid grid-cols-[190px_1fr] min-h-full', className)}>
      <div className="border-r border-sp-line p-2 bg-sp-surface-lo/40 overflow-y-auto">
        <AuthTypePicker
          request={request}
          groups={groups}
          onChange={onChange}
          ariaLabel={ariaLabel}
        />
      </div>
      <div className="p-5 space-y-3 min-w-0 overflow-auto">
        {notices}
        {showInheritedHint && <InheritedAuthHint request={request} />}
        <AuthConfiguration auth={request.auth} onChange={onChange} />
      </div>
    </div>
  );
}
