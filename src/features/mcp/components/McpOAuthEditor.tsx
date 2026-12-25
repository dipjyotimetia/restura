import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import SecretInput from '@/features/auth/components/SecretInput';
import { previewConnectText } from '@/lib/shared/connectSpec';
import { getElectronAPI } from '@/lib/shared/platform';
import type { AuthConfig } from '@/types';

interface OAuthStatus {
  signedIn: boolean;
  canRefresh: boolean;
  expiresAt?: number;
  scope?: string;
  dynamicallyRegistered: boolean;
}

interface McpOAuthEditorProps {
  auth: AuthConfig;
  onChange: (auth: AuthConfig) => void;
  /** MCP server URL (may contain `{{vars}}`) — the protected resource. */
  serverUrl: string;
  disabled?: boolean;
  /** The connection's status: signing in happens while it connects. */
  connectionStatus?: string | undefined;
}

type OAuth2Block = NonNullable<AuthConfig['oauth2']>;

/**
 * MCP OAuth 2.1 sign-in configuration (#856, desktop only). Only flow
 * settings live here; Electron main discovers the authorization server,
 * registers the client (RFC 7591) when no client id is given, runs the PKCE
 * browser sign-in and keeps the tokens in the OS keychain — the renderer only
 * ever sees a plaintext-free status.
 */
export function McpOAuthEditor({
  auth,
  onChange,
  serverUrl,
  disabled,
  connectionStatus,
}: McpOAuthEditorProps) {
  const oauth2: OAuth2Block = auth.oauth2 ?? { accessToken: '', grantType: 'authorization_code' };
  const update = (patch: Partial<OAuth2Block>) =>
    onChange({ ...auth, oauth2: { ...oauth2, ...patch, accessToken: '' } });
  const resolvedUrl = previewConnectText(serverUrl).trim();
  const clientId = oauth2.clientId?.trim() ?? '';
  // The secret is only ever sent to the issuer named beside it.
  const issuerMissing = Boolean(oauth2.clientSecret) && !oauth2.issuer?.trim();
  const [status, setStatus] = useState<OAuthStatus | null>(null);

  const refresh = useCallback(async () => {
    const api = getElectronAPI()?.mcp;
    if (!api?.oauthStatus || !/^https?:\/\//i.test(resolvedUrl)) {
      setStatus(null);
      return;
    }
    try {
      setStatus(await api.oauthStatus({ url: resolvedUrl, ...(clientId ? { clientId } : {}) }));
    } catch {
      setStatus(null);
    }
  }, [resolvedUrl, clientId]);

  // Again whenever a connect ends: it may have signed in, or lost the session.
  useEffect(() => {
    if (connectionStatus !== 'connecting') void refresh();
  }, [refresh, connectionStatus]);

  const signOut = async () => {
    const api = getElectronAPI()?.mcp;
    if (!api?.oauthSignOut || !resolvedUrl) return;
    await api.oauthSignOut({ url: resolvedUrl, ...(clientId ? { clientId } : {}) });
    await refresh();
  };

  return (
    <div className="space-y-3" data-testid="mcp-oauth-editor">
      <div>
        <label htmlFor="mcp-oauth-client-id" className="sp-label mb-1.5 block">
          Client ID
        </label>
        <Input
          id="mcp-oauth-client-id"
          value={oauth2.clientId ?? ''}
          onChange={(event) => update({ clientId: event.target.value })}
          placeholder="Registered for you if empty"
          className="font-mono"
          disabled={disabled}
        />
      </div>
      {clientId && (
        <div>
          <label htmlFor="mcp-oauth-client-secret" className="sp-label mb-1.5 block">
            Client secret
          </label>
          <SecretInput
            id="mcp-oauth-client-secret"
            value={oauth2.clientSecret}
            onChange={(clientSecret) => update({ clientSecret })}
            placeholder="Optional"
            storageLabel="mcp.oauth2.clientSecret"
          />
        </div>
      )}
      {clientId && (
        <div>
          <label htmlFor="mcp-oauth-issuer" className="sp-label mb-1.5 block">
            Authorization server issuer
          </label>
          <Input
            id="mcp-oauth-issuer"
            value={oauth2.issuer ?? ''}
            onChange={(event) => update({ issuer: event.target.value })}
            placeholder="https://auth.example.com"
            className="font-mono"
            disabled={disabled}
            aria-invalid={issuerMissing || undefined}
            aria-describedby={issuerMissing ? 'mcp-oauth-issuer-error' : undefined}
          />
          {issuerMissing && (
            <p id="mcp-oauth-issuer-error" className="mt-1 text-sp-12 text-danger">
              A client secret needs its issuer.
            </p>
          )}
        </div>
      )}
      <div>
        <label htmlFor="mcp-oauth-scope" className="sp-label mb-1.5 block">
          Scope
        </label>
        <Input
          id="mcp-oauth-scope"
          value={oauth2.scope ?? ''}
          onChange={(event) => update({ scope: event.target.value })}
          placeholder="What the server advertises if empty"
          className="font-mono"
          disabled={disabled}
        />
      </div>
      <div>
        <label htmlFor="mcp-oauth-redirect" className="sp-label mb-1.5 block">
          Redirect URI
        </label>
        <Input
          id="mcp-oauth-redirect"
          value={oauth2.redirectUri ?? ''}
          onChange={(event) => update({ redirectUri: event.target.value })}
          placeholder="Optional, e.g. http://127.0.0.1:8080/callback"
          className="font-mono"
          disabled={disabled}
        />
      </div>
      <div
        className="flex items-center justify-between gap-2 text-sp-12 text-sp-muted"
        data-testid="mcp-oauth-status"
      >
        <span>
          {status?.signedIn
            ? `Signed in${
                // A session that renews itself has no end the user must plan for.
                status.expiresAt && !status.canRefresh
                  ? ` until ${new Date(status.expiresAt).toLocaleTimeString()}`
                  : ''
              }`
            : 'Not signed in. Connect opens your browser to sign in.'}
        </span>
        {(status?.signedIn || status?.dynamicallyRegistered) && (
          <Button variant="ghost" size="sm" onClick={() => void signOut()} disabled={disabled}>
            Sign out
          </Button>
        )}
      </div>
    </div>
  );
}
