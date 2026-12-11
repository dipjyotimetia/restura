import type { AuthConfig } from '@/types';

/**
 * Writes a token that an OAuth 2.0 flow issued. `apply` receives the target's
 * auth as it is when the token arrives and returns the auth to save, or null
 * to drop the token (the target no longer uses OAuth 2.0).
 */
export type IssuedTokenWriter = (apply: (current: AuthConfig) => AuthConfig | null) => void;

export interface AuthEditorProps {
  auth: AuthConfig;
  onChange: (auth: AuthConfig) => void;
  /**
   * Called when an OAuth 2.0 token flow starts. Returns where its token is
   * written once issued, pinned to the request the flow started on, so a token
   * that arrives after a tab switch never lands on another tab. When absent
   * (or it returns undefined) the token is merged into the editor's latest
   * `auth` through `onChange`.
   */
  bindTokenTarget?: () => IssuedTokenWriter | undefined;
}
