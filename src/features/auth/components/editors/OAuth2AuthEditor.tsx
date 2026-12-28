import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import { unwrapSecret } from '@shared/secrets/secret-ref';
import { scanVariableTokens } from '@shared/variables/tokens';
import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  authorizeWithPopup,
  buildAuthorizationUrl,
  exchangeCodeForToken,
  fetchClientCredentialsToken,
  fetchDeviceCode,
  fetchPasswordToken,
  type OAuth2TokenResponse,
  pollForDeviceToken,
  tokenExpiresAt,
} from '@/features/auth/lib/oauth2';
import {
  authorizeWithBrowser,
  hasBrowserSignIn,
  LOOPBACK_REDIRECT,
} from '@/features/auth/lib/oauth2-browser';
import { createProxiedTokenFetch } from '@/features/auth/lib/oauth2-transport';
import { isRendererReadableSecret } from '@/features/auth/lib/readableSecret';
import { resolveEffectiveSettings } from '@/features/http/lib/effectiveSettings';
import { buildDesktopTransportConfig } from '@/features/http/lib/requestExecutor';
import {
  buildActiveRequestVariableResolution,
  collectionScopedResolver,
} from '@/lib/shared/activeRequestScopes';
import { resolveRequestScopeText } from '@/lib/shared/resolveRequestScope';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AuthConfig } from '@/types';
import SecretInput from '../SecretInput';
import { type DeviceCodeInfo, DeviceCodeNotice } from './DeviceCodeNotice';
import type { AuthEditorProps } from './types';

type OAuth2Settings = NonNullable<AuthConfig['oauth2']>;

/**
 * The flow's settings with `{{vars}}` resolved in the active request scope (token
 * URL, client id / secret, scope, username, password, audience-like fields), as
 * the send resolves them. A secret that exists only as a desktop keychain handle
 * cannot be read here, so a reference to one is reported instead of being sent
 * to the token endpoint as literal `{{name}}` text.
 */
function resolveFlowSettings(auth: AuthConfig): OAuth2Settings | undefined {
  const { values, secretVariables, sendSecretNames, collectionId } =
    buildActiveRequestVariableResolution();
  // Pinned to the request's collection when the flow starts, as a send is.
  const storePass = collectionScopedResolver(collectionId);
  const resolved = resolveAuthVariables(auth, (text) =>
    resolveRequestScopeText(
      text,
      {
        values,
        secretNames: sendSecretNames,
        resolveVariables: storePass,
      },
      'OAuth 2.0 token request'
    )
  );
  const leftover = Object.values(resolved.oauth2 ?? {})
    .filter((value): value is string => typeof value === 'string')
    .flatMap((value) => scanVariableTokens(value))
    .find(({ name }) => Object.hasOwn(secretVariables, name));
  if (leftover) {
    throw new Error(
      `The variable "${leftover.name}" is stored in the keychain, so it can't be read here to get a token. Enter the value directly, or paste an access token below.`
    );
  }
  return resolved.oauth2;
}

/**
 * Apply a fresh token response. The refresh token and expiry always come from
 * this response: stale ones from an earlier token are dropped, so auto-refresh
 * never replays a consumed refresh token over a newer access token.
 */
function withIssuedToken(
  oauth: OAuth2Settings,
  response: OAuth2TokenResponse,
  nowMs: number
): OAuth2Settings {
  const { refreshToken: _staleRefresh, expiresAt: _staleExpiry, ...rest } = oauth;
  const expiresAt = tokenExpiresAt(nowMs, response.expires_in);
  return {
    ...rest,
    accessToken: { kind: 'inline', value: response.access_token },
    ...(response.token_type !== undefined && { tokenType: response.token_type }),
    ...(response.refresh_token !== undefined && {
      refreshToken: { kind: 'inline', value: response.refresh_token },
    }),
    ...(expiresAt !== undefined && { expiresAt }),
  };
}

/** Desktop transport settings of the open HTTP request, for a token URL. */
function activeRequestTransport(tokenUrl: string) {
  const { tabs, activeTabId } = useRequestStore.getState();
  const request = tabs.find((tab) => tab.id === activeTabId)?.request;
  const globalSettings = useSettingsStore.getState().settings;
  const requestSettings = request?.type === 'http' ? request.settings : undefined;
  return buildDesktopTransportConfig(
    resolveEffectiveSettings(requestSettings, globalSettings),
    globalSettings,
    tokenUrl
  );
}

export function OAuth2AuthEditor({ auth, onChange, bindTokenTarget }: AuthEditorProps) {
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [deviceCodeInfo, setDeviceCodeInfo] = useState<DeviceCodeInfo | null>(null);
  const [inBrowser, setInBrowser] = useState(false);
  // The device-code poll can run for minutes: unmounting the editor (switching
  // tab / auth type) cancels it, and says so, instead of leaving it polling the IdP.
  const flowAbortRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (!flowAbortRef.current) return;
      flowAbortRef.current.abort();
      toast.info('Sign-in stopped', {
        id: 'oauth2-flow-stopped',
        description: 'Its Auth panel was closed before a token arrived. Get a new one there.',
      });
    },
    []
  );
  // The auth as last rendered: a token that arrives later merges into the
  // settings edited meanwhile instead of the snapshot the flow started with.
  const latestAuthRef = useRef(auth);
  useEffect(() => {
    latestAuthRef.current = auth;
  }, [auth]);
  const oauth2 = auth.oauth2;
  const grantType = oauth2?.grantType ?? 'authorization_code';
  const browserSignIn = hasBrowserSignIn();

  if (auth.type !== 'oauth2') return null;

  const handleGetToken = async () => {
    if (!auth.oauth2) return;
    // The grant shown is the one used, also while the default was never touched.
    const oauth = { ...auth.oauth2, grantType };
    if (!oauth.tokenUrl || !oauth.clientId) {
      setTokenError('Enter a client ID and a token URL');
      return;
    }

    // A keychain handle or external-vault reference is opaque in the renderer
    // (ADR-0007): reading it yields a masked placeholder, which must never be
    // sent to the token endpoint as a credential.
    const unreadable = !isRendererReadableSecret(oauth.clientSecret)
      ? 'client secret'
      : !isRendererReadableSecret(oauth.password)
        ? 'password'
        : undefined;
    if (unreadable) {
      setTokenError(
        `The ${unreadable} is stored in the keychain or an external vault, so it can't be read here to get a token. Enter it directly, or paste an access token below.`
      );
      return;
    }

    setTokenLoading(true);
    setTokenError(null);
    setDeviceCodeInfo(null);

    // Token requests go through the app's HTTP transport (Worker / desktop
    // IPC), not a direct renderer fetch: SSRF guard, no CORS, no renderer CSP.
    // On desktop they use the open request's TLS / certificate / proxy settings
    // (workspace defaults when editing folder or collection auth).
    flowAbortRef.current?.abort();
    const flow = new AbortController();
    flowAbortRef.current = flow;
    // Pinned now: the token belongs to the request the flow started on, even if
    // another tab is active when it arrives.
    const writeToken = bindTokenTarget?.();
    const transport = {
      fetch: createProxiedTokenFetch(activeRequestTransport),
      signal: flow.signal,
    };

    try {
      // The template `oauth` is what gets saved; only the request uses the resolved copy.
      const flowOauth = resolveFlowSettings(auth) ?? oauth;
      const config = {
        grantType,
        clientId: flowOauth.clientId ?? oauth.clientId,
        tokenUrl: flowOauth.tokenUrl ?? oauth.tokenUrl,
        ...(flowOauth.clientSecret !== undefined && {
          clientSecret: unwrapSecret(flowOauth.clientSecret),
        }),
        ...(oauth.clientAuthentication !== undefined && {
          clientAuthentication: oauth.clientAuthentication,
        }),
        ...(flowOauth.authorizationUrl !== undefined && {
          authorizationUrl: flowOauth.authorizationUrl,
        }),
        ...(flowOauth.deviceAuthorizationUrl !== undefined && {
          deviceAuthorizationUrl: flowOauth.deviceAuthorizationUrl,
        }),
        ...(flowOauth.redirectUri !== undefined && { redirectUri: flowOauth.redirectUri }),
        ...(flowOauth.scope !== undefined && { scope: flowOauth.scope }),
        ...(flowOauth.username !== undefined && { username: flowOauth.username }),
        ...(flowOauth.password !== undefined && { password: unwrapSecret(flowOauth.password) }),
      };

      let response: OAuth2TokenResponse;

      if (oauth.grantType === 'client_credentials') {
        response = await fetchClientCredentialsToken(config, transport);
      } else if (oauth.grantType === 'password') {
        response = await fetchPasswordToken(config, transport);
      } else if (oauth.grantType === 'authorization_code') {
        if (browserSignIn) {
          const redirectUri = config.redirectUri?.trim();
          const { url, codeVerifier, state } = await buildAuthorizationUrl({
            ...config,
            redirectUri: redirectUri || LOOPBACK_REDIRECT,
          });
          setInBrowser(true);
          const result = await authorizeWithBrowser(
            {
              authorizationUrl: url,
              tokenUrl: config.tokenUrl,
              state,
              ...(redirectUri && { redirectUri }),
            },
            flow.signal
          );
          setInBrowser(false);
          response = await exchangeCodeForToken(
            { ...config, redirectUri: result.redirectUri },
            result.code,
            codeVerifier,
            transport
          );
        } else {
          const { url, codeVerifier, state } = await buildAuthorizationUrl(config);
          const result = await authorizeWithPopup(url, state);
          if (!result) {
            setTokenError('Authorization was cancelled or the popup was blocked');
            return;
          }
          response = await exchangeCodeForToken(config, result.code, codeVerifier, transport);
        }
      } else if (oauth.grantType === 'device_code') {
        const device = await fetchDeviceCode(config, transport);
        setDeviceCodeInfo({ userCode: device.user_code, verificationUri: device.verification_uri });
        response = await pollForDeviceToken(
          config,
          device.device_code,
          device.interval ?? 5,
          Math.ceil(device.expires_in / (device.interval ?? 5)),
          transport
        );
        setDeviceCodeInfo(null);
      } else {
        setTokenError('Unsupported grant type');
        return;
      }

      if (flow.signal.aborted) return;
      const issued = response;
      const issuedAt = Date.now();
      // Merge into the target's current auth; drop the token if it no longer
      // uses OAuth 2.0 (the type was switched while the flow ran).
      const applyToken = (current: AuthConfig): AuthConfig | null =>
        current.type === 'oauth2'
          ? {
              ...current,
              oauth2: withIssuedToken(
                // The grant that issued the token: exports and the CLI read it.
                { ...(current.oauth2 ?? oauth), grantType: current.oauth2?.grantType ?? grantType },
                issued,
                issuedAt
              ),
            }
          : null;
      if (writeToken) {
        writeToken(applyToken);
      } else {
        const next = applyToken(latestAuthRef.current);
        if (next) onChange(next);
      }
    } catch (error) {
      if (flow.signal.aborted) return;
      setTokenError(error instanceof Error ? error.message : 'Failed to get token');
    } finally {
      if (flowAbortRef.current === flow) {
        flowAbortRef.current = null;
        // A failed or expired device flow must not leave its user code on screen.
        setDeviceCodeInfo(null);
        setInBrowser(false);
        setTokenLoading(false);
      }
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="auth-oauth2-grant-type" className="text-sm font-medium mb-2 block">
          Grant type
        </label>
        <Select
          value={grantType}
          onValueChange={(value) =>
            onChange({ ...auth, oauth2: { ...oauth2!, grantType: value as typeof grantType } })
          }
        >
          <SelectTrigger id="auth-oauth2-grant-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="authorization_code">Authorization code (PKCE)</SelectItem>
            <SelectItem value="client_credentials">Client credentials</SelectItem>
            <SelectItem value="password">Password</SelectItem>
            <SelectItem value="device_code">Device code</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div>
        <label htmlFor="auth-oauth2-client-id" className="text-sm font-medium mb-2 block">
          Client ID
        </label>
        <Input
          id="auth-oauth2-client-id"
          value={oauth2?.clientId ?? ''}
          onChange={(event) =>
            onChange({ ...auth, oauth2: { ...oauth2!, clientId: event.target.value } })
          }
        />
      </div>
      <div>
        <label htmlFor="auth-oauth2-client-secret" className="text-sm font-medium mb-2 block">
          {grantType === 'authorization_code' ? 'Client secret (optional)' : 'Client secret'}
        </label>
        <SecretInput
          id="auth-oauth2-client-secret"
          value={oauth2?.clientSecret}
          onChange={(clientSecret) => onChange({ ...auth, oauth2: { ...oauth2!, clientSecret } })}
          storageLabel="oauth2.clientSecret"
        />
      </div>
      <div>
        <label
          htmlFor="auth-oauth2-client-authentication"
          className="text-sm font-medium mb-2 block"
        >
          Client authentication
        </label>
        <Select
          value={oauth2?.clientAuthentication ?? 'body'}
          onValueChange={(value) =>
            onChange({
              ...auth,
              oauth2: { ...oauth2!, clientAuthentication: value === 'basic' ? 'basic' : 'body' },
            })
          }
        >
          <SelectTrigger id="auth-oauth2-client-authentication">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="body">Send in the request body</SelectItem>
            <SelectItem value="basic">Send as Basic auth header</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {grantType === 'authorization_code' && (
        <div>
          <label htmlFor="auth-oauth2-authorization-url" className="text-sm font-medium mb-2 block">
            Authorization URL
          </label>
          <Input
            id="auth-oauth2-authorization-url"
            value={oauth2?.authorizationUrl ?? ''}
            onChange={(event) =>
              onChange({ ...auth, oauth2: { ...oauth2!, authorizationUrl: event.target.value } })
            }
            placeholder="https://auth.example.com/authorize"
            className="font-mono"
          />
        </div>
      )}
      {grantType === 'device_code' && (
        <div>
          <label
            htmlFor="auth-oauth2-device-authorization-url"
            className="text-sm font-medium mb-2 block"
          >
            Device authorization URL
          </label>
          <Input
            id="auth-oauth2-device-authorization-url"
            value={oauth2?.deviceAuthorizationUrl ?? ''}
            onChange={(event) =>
              onChange({
                ...auth,
                oauth2: { ...oauth2!, deviceAuthorizationUrl: event.target.value },
              })
            }
            placeholder="https://auth.example.com/device_authorization"
            className="font-mono"
          />
        </div>
      )}
      <div>
        <label htmlFor="auth-oauth2-token-url" className="text-sm font-medium mb-2 block">
          Token URL
        </label>
        <Input
          id="auth-oauth2-token-url"
          value={oauth2?.tokenUrl ?? ''}
          onChange={(event) =>
            onChange({ ...auth, oauth2: { ...oauth2!, tokenUrl: event.target.value } })
          }
          placeholder="https://auth.example.com/token"
          className="font-mono"
        />
      </div>
      {grantType === 'authorization_code' && (
        <div>
          <label htmlFor="auth-oauth2-redirect-uri" className="text-sm font-medium mb-2 block">
            {browserSignIn ? 'Redirect URI (optional)' : 'Redirect URI'}
          </label>
          <Input
            id="auth-oauth2-redirect-uri"
            value={oauth2?.redirectUri ?? ''}
            onChange={(event) =>
              onChange({ ...auth, oauth2: { ...oauth2!, redirectUri: event.target.value } })
            }
            placeholder={
              browserSignIn ? 'http://127.0.0.1:8080/callback' : 'https://your-app.com/callback'
            }
            className="font-mono"
          />
        </div>
      )}
      <div>
        <label htmlFor="auth-oauth2-scope" className="text-sm font-medium mb-2 block">
          Scope (optional)
        </label>
        <Input
          id="auth-oauth2-scope"
          value={oauth2?.scope ?? ''}
          onChange={(event) =>
            onChange({ ...auth, oauth2: { ...oauth2!, scope: event.target.value } })
          }
          placeholder="openid email profile"
        />
      </div>
      {grantType === 'password' && (
        <>
          <div>
            <label htmlFor="auth-oauth2-username" className="text-sm font-medium mb-2 block">
              Username
            </label>
            <Input
              id="auth-oauth2-username"
              value={oauth2?.username ?? ''}
              onChange={(event) =>
                onChange({ ...auth, oauth2: { ...oauth2!, username: event.target.value } })
              }
            />
          </div>
          <div>
            <label htmlFor="auth-oauth2-password" className="text-sm font-medium mb-2 block">
              Password
            </label>
            <SecretInput
              id="auth-oauth2-password"
              value={oauth2?.password}
              onChange={(password) => onChange({ ...auth, oauth2: { ...oauth2!, password } })}
              storageLabel="oauth2.password"
            />
          </div>
        </>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={handleGetToken}
        disabled={tokenLoading}
        className="w-full"
      >
        {tokenLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
        {tokenLoading ? 'Getting token…' : 'Get access token'}
      </Button>
      {deviceCodeInfo && (
        <DeviceCodeNotice info={deviceCodeInfo} onCancel={() => flowAbortRef.current?.abort()} />
      )}
      {inBrowser && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <p role="status">Sign in on the page that opened in your browser.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => flowAbortRef.current?.abort()}
          >
            Cancel
          </Button>
        </div>
      )}
      {tokenError && (
        <p role="alert" className="text-xs text-danger">
          {tokenError}
        </p>
      )}
      <div className="border-t border-border pt-4">
        <label htmlFor="auth-oauth2-access-token" className="text-sm font-medium mb-2 block">
          Access token
        </label>
        <SecretInput
          id="auth-oauth2-access-token"
          value={oauth2?.accessToken}
          onChange={(accessToken) => onChange({ ...auth, oauth2: { ...oauth2!, accessToken } })}
          placeholder="Token will appear here after authorization"
          storageLabel="oauth2.accessToken"
        />
      </div>
      <div>
        <label htmlFor="auth-oauth2-token-type" className="text-sm font-medium mb-2 block">
          Token type (optional)
        </label>
        <Input
          id="auth-oauth2-token-type"
          value={oauth2?.tokenType ?? ''}
          onChange={(event) =>
            onChange({ ...auth, oauth2: { ...oauth2!, tokenType: event.target.value } })
          }
          placeholder="Bearer"
        />
      </div>
    </div>
  );
}
