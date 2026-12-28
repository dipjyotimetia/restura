import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { getElectronAPI } from '@/lib/shared/platform';

/** The desktop app signs in with the system browser instead of a popup. */
export function hasBrowserSignIn(): boolean {
  return getElectronAPI()?.oauth !== undefined;
}

/** Replaced in main with the address it listens on; a config without one is refused. */
export const LOOPBACK_REDIRECT = 'http://127.0.0.1/oauth/callback';

/**
 * Signs in with the system browser. The redirect comes back to a listener on
 * this computer, so the result names the redirect URI the code was issued for:
 * the token request has to repeat it.
 */
export async function authorizeWithBrowser(
  input: { authorizationUrl: string; tokenUrl: string; state: string; redirectUri?: string },
  signal: AbortSignal
): Promise<{ code: string; redirectUri: string }> {
  const oauth = getElectronAPI()?.oauth;
  if (!oauth) throw new Error('Browser sign-in needs the desktop app');
  signal.throwIfAborted();
  const cancel = () => void oauth.cancelSignIn().catch(() => undefined);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await oauth.signIn(input).catch((error: unknown) => {
      throw new Error(ipcErrorMessage(error, 'Sign-in failed'));
    });
    if (!result.ok) throw new Error(result.error);
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
