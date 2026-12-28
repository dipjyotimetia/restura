export type OAuthSignInResult =
  { ok: true; code: string; redirectUri: string } | { ok: false; error: string };

/** Authorization-code sign-in in the system browser, with a redirect to this computer. */
export interface ElectronOAuthAPI {
  signIn: (input: {
    /** Carries the PKCE challenge. Main sets its `redirect_uri` and `state`. */
    authorizationUrl: string;
    tokenUrl: string;
    state: string;
    /** `http://127.0.0.1:<port>/…` when the server needs an exact one; else a free port. */
    redirectUri?: string;
  }) => Promise<OAuthSignInResult>;
  cancelSignIn: () => Promise<void>;
}
