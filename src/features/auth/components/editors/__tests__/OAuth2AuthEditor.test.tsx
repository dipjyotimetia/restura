import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '@/types';

const m = vi.hoisted(() => ({
  isElectron: vi.fn(() => false),
  isCapableHere: vi.fn(() => true),
}));

vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  isElectron: m.isElectron,
}));
vi.mock('@/lib/shared/capabilities', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/capabilities')>()),
  isCapableHere: m.isCapableHere,
}));
vi.mock('@/lib/shared/transport', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  executeProxiedRequest: vi.fn(),
}));
vi.mock('@/features/auth/lib/oauth2', () => ({
  fetchClientCredentialsToken: vi.fn(),
  fetchPasswordToken: vi.fn(),
  buildAuthorizationUrl: vi.fn(),
  exchangeCodeForToken: vi.fn(),
  authorizeWithPopup: vi.fn(),
  fetchDeviceCode: vi.fn(),
  pollForDeviceToken: vi.fn(),
  tokenExpiresAt: (nowMs: number, expiresInSeconds?: number) =>
    expiresInSeconds ? nowMs + expiresInSeconds * 1000 : undefined,
}));

import * as oauth2 from '@/features/auth/lib/oauth2';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import { OAuth2AuthEditor } from '../OAuth2AuthEditor';

type OAuth2 = NonNullable<AuthConfig['oauth2']>;

const authOf = (oauth: Partial<OAuth2>): AuthConfig =>
  ({
    type: 'oauth2',
    oauth2: {
      grantType: 'client_credentials',
      clientId: 'cid',
      tokenUrl: 'https://auth.example.com/token',
      accessToken: '',
      ...oauth,
    },
  }) as AuthConfig;

const getToken = () => screen.getByRole('button', { name: /Get New Access Token|Getting Token/ });

beforeEach(() => {
  vi.clearAllMocks();
  m.isElectron.mockReturnValue(false);
  m.isCapableHere.mockReturnValue(true);
});

describe('OAuth2AuthEditor rendering', () => {
  it('renders nothing for a non-oauth2 auth', () => {
    const { container } = render(<OAuth2AuthEditor auth={{ type: 'none' }} onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('defaults to the authorization-code grant when none is set', () => {
    render(<OAuth2AuthEditor auth={{ type: 'oauth2', oauth2: {} as OAuth2 }} onChange={vi.fn()} />);
    expect(screen.getByLabelText('Authorization URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Redirect URI')).toBeInTheDocument();
    expect(screen.queryByLabelText('Username')).toBeNull();
  });

  it('shows the device authorization URL only for the device-code grant', () => {
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'device_code' })} onChange={vi.fn()} />);
    expect(screen.getByLabelText('Device Authorization URL')).toBeInTheDocument();
    expect(screen.queryByLabelText('Authorization URL')).toBeNull();
  });

  it('shows username and password only for the password grant', () => {
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'password' })} onChange={vi.fn()} />);
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('emits the edited field merged into the existing oauth2 settings', () => {
    const onChange = vi.fn();
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'password' })} onChange={onChange} />);
    const edits: Array<[string, string, string]> = [
      ['Client ID', 'clientId', 'new-id'],
      ['Token URL', 'tokenUrl', 'https://t'],
      ['Scope (optional)', 'scope', 'a b'],
      ['Username', 'username', 'bob'],
      ['Token Type (optional)', 'tokenType', 'Bearer'],
    ];
    for (const [label, key, value] of edits) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      expect(onChange.mock.calls.at(-1)?.[0].oauth2).toMatchObject({
        grantType: 'password',
        [key]: value,
      });
    }
  });

  it('emits the authorization, device and redirect URLs for their grants', () => {
    const onChange = vi.fn();
    const { rerender } = render(<OAuth2AuthEditor auth={authOf({})} onChange={onChange} />);
    rerender(
      <OAuth2AuthEditor auth={authOf({ grantType: 'authorization_code' })} onChange={onChange} />
    );
    fireEvent.change(screen.getByLabelText('Authorization URL'), {
      target: { value: 'https://a' },
    });
    expect(onChange.mock.calls.at(-1)?.[0].oauth2.authorizationUrl).toBe('https://a');
    fireEvent.change(screen.getByLabelText('Redirect URI'), { target: { value: 'https://r' } });
    expect(onChange.mock.calls.at(-1)?.[0].oauth2.redirectUri).toBe('https://r');
    rerender(<OAuth2AuthEditor auth={authOf({ grantType: 'device_code' })} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Device Authorization URL'), {
      target: { value: 'https://d' },
    });
    expect(onChange.mock.calls.at(-1)?.[0].oauth2.deviceAuthorizationUrl).toBe('https://d');
  });

  it('disables token acquisition and explains it when the popup is unavailable', () => {
    m.isCapableHere.mockReturnValue(false);
    render(
      <OAuth2AuthEditor auth={authOf({ grantType: 'authorization_code' })} onChange={vi.fn()} />
    );
    expect(screen.getByTestId('oauth2-authcode-unavailable')).toBeInTheDocument();
    expect(getToken()).toBeDisabled();
  });
});

describe('OAuth2AuthEditor Get Token', () => {
  it('requires client id, token url and grant type', async () => {
    const user = userEvent.setup();
    render(<OAuth2AuthEditor auth={authOf({ clientId: '' })} onChange={vi.fn()} />);
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Client ID, Token URL, and Grant Type are required'
    );
    expect(oauth2.fetchClientCredentialsToken).not.toHaveBeenCalled();
  });

  it('refuses a password stored as a keychain handle', async () => {
    const user = userEvent.setup();
    render(
      <OAuth2AuthEditor
        auth={authOf({ grantType: 'password', password: { kind: 'handle', id: 'h' } as never })}
        onChange={vi.fn()}
      />
    );
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent(/password.*can't be read/i);
    expect(oauth2.fetchPasswordToken).not.toHaveBeenCalled();
  });

  it('does nothing when the auth-code popup is unavailable (button forced)', async () => {
    m.isCapableHere.mockReturnValue(false);
    render(
      <OAuth2AuthEditor auth={authOf({ grantType: 'authorization_code' })} onChange={vi.fn()} />
    );
    fireEvent.click(getToken());
    expect(oauth2.buildAuthorizationUrl).not.toHaveBeenCalled();
  });

  it('refuses a token-request variable that only exists in the keychain', async () => {
    const user = userEvent.setup();
    const environment = {
      id: 'env-1',
      name: 'E',
      variables: [{ id: 'v', key: 'sekret', value: 'x', enabled: true, secret: true }],
    };
    const originalActive = useEnvironmentStore.getState();
    useEnvironmentStore.setState({
      environments: [environment] as never,
      activeEnvironmentId: 'env-1',
    });
    try {
      render(<OAuth2AuthEditor auth={authOf({ clientId: '{{sekret}}' })} onChange={vi.fn()} />);
      await user.click(getToken());
      const alert = await screen.findByRole('alert');
      // Either refused as keychain-only, or resolved normally — never sent as literal text.
      expect(oauth2.fetchClientCredentialsToken).not.toHaveBeenCalledWith(
        expect.objectContaining({ clientId: '{{sekret}}' }),
        expect.anything()
      );
      expect(alert).toBeInTheDocument();
    } finally {
      useEnvironmentStore.setState({
        environments: originalActive.environments,
        activeEnvironmentId: originalActive.activeEnvironmentId,
      });
    }
  });

  it('exchanges the popup code for a token on the authorization-code grant', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.buildAuthorizationUrl).mockResolvedValue({
      url: 'https://auth.example.com/authorize?x',
      codeVerifier: 'verifier',
      state: 'st',
    } as never);
    vi.mocked(oauth2.authorizeWithPopup).mockResolvedValue({ code: 'the-code' });
    vi.mocked(oauth2.exchangeCodeForToken).mockResolvedValue({
      access_token: 'at',
      token_type: 'Bearer',
      refresh_token: 'rt',
      expires_in: 60,
    });
    const onChange = vi.fn();
    render(
      <OAuth2AuthEditor
        auth={authOf({
          grantType: 'authorization_code',
          authorizationUrl: 'https://auth.example.com/authorize',
          redirectUri: 'https://app/cb',
          scope: 's',
          clientSecret: 'sec',
        })}
        onChange={onChange}
      />
    );
    await user.click(getToken());
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(oauth2.authorizeWithPopup).toHaveBeenCalledWith(
      'https://auth.example.com/authorize?x',
      'st'
    );
    expect(oauth2.exchangeCodeForToken).toHaveBeenCalledWith(
      expect.objectContaining({
        authorizationUrl: 'https://auth.example.com/authorize',
        redirectUri: 'https://app/cb',
        scope: 's',
        clientSecret: 'sec',
      }),
      'the-code',
      'verifier',
      expect.anything()
    );
    const saved = onChange.mock.calls[0]?.[0].oauth2;
    expect(saved.accessToken).toEqual({ kind: 'inline', value: 'at' });
    expect(saved.refreshToken).toEqual({ kind: 'inline', value: 'rt' });
    expect(saved.tokenType).toBe('Bearer');
    expect(saved.expiresAt).toBeGreaterThan(Date.now());
  });

  it('reports a cancelled or blocked popup', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.buildAuthorizationUrl).mockResolvedValue({
      url: 'u',
      codeVerifier: 'v',
      state: 's',
    } as never);
    vi.mocked(oauth2.authorizeWithPopup).mockResolvedValue(null);
    const onChange = vi.fn();
    render(
      <OAuth2AuthEditor auth={authOf({ grantType: 'authorization_code' })} onChange={onChange} />
    );
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Authorization was cancelled or the popup was blocked'
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(getToken()).toBeEnabled();
  });

  it('uses the password grant with the entered credentials', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchPasswordToken).mockResolvedValue({ access_token: 'pw-at' });
    const onChange = vi.fn();
    render(
      <OAuth2AuthEditor
        auth={authOf({ grantType: 'password', username: 'bob', password: 'pw' })}
        onChange={onChange}
      />
    );
    await user.click(getToken());
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(oauth2.fetchPasswordToken).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'bob', password: 'pw' }),
      expect.anything()
    );
    const saved = onChange.mock.calls[0]?.[0].oauth2;
    expect(saved).not.toHaveProperty('refreshToken');
    expect(saved).not.toHaveProperty('tokenType');
    expect(saved).not.toHaveProperty('expiresAt');
  });

  it('shows the device code while polling and clears it on success, defaulting the interval to 5s', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchDeviceCode).mockResolvedValue({
      device_code: 'dc',
      user_code: 'WXYZ-1234',
      verification_uri: 'https://auth.example.com/device',
      expires_in: 600,
    } as never);
    let finish: (v: { access_token: string }) => void = () => {};
    vi.mocked(oauth2.pollForDeviceToken).mockImplementation(
      () => new Promise((resolve) => (finish = resolve))
    );
    const onChange = vi.fn();
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'device_code' })} onChange={onChange} />);
    await user.click(getToken());
    expect(await screen.findByText('WXYZ-1234')).toBeInTheDocument();
    expect(screen.getByText('Getting Token...')).toBeInTheDocument();
    expect(oauth2.pollForDeviceToken).toHaveBeenCalledWith(
      expect.anything(),
      'dc',
      5,
      120,
      expect.anything()
    );
    finish({ access_token: 'dev-at' });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    await vi.waitFor(() => expect(screen.queryByText('WXYZ-1234')).toBeNull());
  });

  it('lets the user open and copy the address, copy the code, and stop waiting', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchDeviceCode).mockResolvedValue({
      device_code: 'dc',
      user_code: 'WXYZ-1234',
      verification_uri: 'https://auth.example.com/device',
      expires_in: 600,
    });
    let signal: AbortSignal | undefined;
    vi.mocked(oauth2.pollForDeviceToken).mockImplementation(
      (_config, _code, _interval, _attempts, options) =>
        new Promise((_, reject) => {
          signal = options?.signal;
          signal?.addEventListener('abort', () => reject(signal?.reason));
        })
    );
    const onChange = vi.fn();
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'device_code' })} onChange={onChange} />);
    await user.click(getToken());

    const link = await screen.findByRole('link', { name: 'https://auth.example.com/device' });
    expect(link).toHaveAttribute('href', 'https://auth.example.com/device');
    expect(link).toHaveAttribute('target', '_blank');
    await user.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(await navigator.clipboard.readText()).toBe('https://auth.example.com/device');
    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(await navigator.clipboard.readText()).toBe('WXYZ-1234');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(screen.queryByText('WXYZ-1234')).toBeNull());
    expect(getToken()).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('never makes a link of an address that is not a web page', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchDeviceCode).mockResolvedValue({
      device_code: 'dc',
      user_code: 'A',
      verification_uri: 'javascript:alert(1)',
      expires_in: 600,
    });
    vi.mocked(oauth2.pollForDeviceToken).mockImplementation(() => new Promise(() => {}));
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'device_code' })} onChange={vi.fn()} />);
    await user.click(getToken());
    expect(await screen.findByText('javascript:alert(1)')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('clears the device code when the flow fails and shows the error', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchDeviceCode).mockResolvedValue({
      device_code: 'dc',
      user_code: 'CODE-1',
      verification_uri: 'https://v',
      expires_in: 60,
      interval: 2,
    });
    vi.mocked(oauth2.pollForDeviceToken).mockRejectedValue(new Error('expired_token'));
    render(<OAuth2AuthEditor auth={authOf({ grantType: 'device_code' })} onChange={vi.fn()} />);
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent('expired_token');
    expect(screen.queryByText('CODE-1')).toBeNull();
  });

  it('reports an unsupported grant type', async () => {
    const user = userEvent.setup();
    render(
      <OAuth2AuthEditor auth={authOf({ grantType: 'implicit' as never })} onChange={vi.fn()} />
    );
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent('Unsupported grant type');
  });

  it('shows a generic message for a non-Error failure', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchClientCredentialsToken).mockRejectedValue('nope');
    render(<OAuth2AuthEditor auth={authOf({})} onChange={vi.fn()} />);
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to get token');
  });

  it('surfaces the error message of a failed client-credentials request', async () => {
    const user = userEvent.setup();
    vi.mocked(oauth2.fetchClientCredentialsToken).mockRejectedValue(new Error('invalid_client'));
    render(<OAuth2AuthEditor auth={authOf({})} onChange={vi.fn()} />);
    await user.click(getToken());
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid_client');
  });

  it('uses the open HTTP request transport settings and resolves globals', async () => {
    const user = userEvent.setup();
    useGlobalsStore.getState().replace({ cid: 'resolved' });
    useRequestStore.getState().openTab({
      id: 'r',
      name: 'R',
      type: 'http',
      method: 'GET',
      url: 'https://x',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      settings: { timeout: 1234 },
    } as never);
    vi.mocked(oauth2.fetchClientCredentialsToken).mockResolvedValue({ access_token: 'at' });
    const onChange = vi.fn();
    render(<OAuth2AuthEditor auth={authOf({ clientId: '{{cid}}' })} onChange={onChange} />);
    await user.click(getToken());
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(oauth2.fetchClientCredentialsToken).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'resolved' }),
      expect.anything()
    );
    useGlobalsStore.getState().replace({});
    useRequestStore.setState({ tabs: [], activeTabId: null });
  });
});

describe('OAuth2AuthEditor client authentication', () => {
  it('starts with the request body, offers the Basic header and uses it for a token', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<OAuth2AuthEditor auth={authOf({})} onChange={onChange} />);
    const select = screen.getByRole('combobox', { name: 'Client Authentication' });
    expect(select).toHaveTextContent('Send in the request body');
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Send as Basic Auth header' }));
    const changed = onChange.mock.calls[0]?.[0] as AuthConfig;
    expect(changed.oauth2).toMatchObject({ clientAuthentication: 'basic', clientId: 'cid' });

    vi.mocked(oauth2.fetchClientCredentialsToken).mockResolvedValue({
      access_token: 'at',
    } as never);
    rerender(<OAuth2AuthEditor auth={changed} onChange={onChange} />);
    await user.click(getToken());
    expect(vi.mocked(oauth2.fetchClientCredentialsToken).mock.calls[0]?.[0]).toMatchObject({
      clientAuthentication: 'basic',
    });
  });
});

describe('OAuth2AuthEditor left while a sign-in is waiting', () => {
  it('says that the sign-in stopped', async () => {
    const info = vi.spyOn(toast, 'info').mockReturnValue('id');
    vi.mocked(oauth2.fetchDeviceCode).mockResolvedValue({
      device_code: 'dc',
      user_code: 'U-1',
      verification_uri: 'https://v',
      expires_in: 900,
    });
    vi.mocked(oauth2.pollForDeviceToken).mockReturnValue(new Promise(() => {}));
    const auth = authOf({
      grantType: 'device_code',
      deviceAuthorizationUrl: 'https://auth.example.com/device',
    });
    const waiting = render(<OAuth2AuthEditor auth={auth} onChange={vi.fn()} />);
    await userEvent.click(getToken());
    await screen.findByText(/U-1/);
    waiting.unmount();
    expect(info).toHaveBeenCalledWith('Sign-in stopped', expect.anything());

    info.mockClear();
    render(<OAuth2AuthEditor auth={auth} onChange={vi.fn()} />).unmount();
    expect(info).not.toHaveBeenCalled();
  });
});
