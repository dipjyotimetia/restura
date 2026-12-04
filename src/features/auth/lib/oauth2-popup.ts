// Opens the auth URL in a popup and waits for the redirect to carry a `code` param.
// This browser adapter stays outside the backend-agnostic OAuth protocol core.

/**
 * The redirect's parameters from the query AND the fragment: an implicit-style
 * IdP answers in `#code=…`, and a hash-routed callback page carries them after
 * the route (`#/callback?code=…`). The query wins on a repeated name.
 */
function redirectParams(url: URL): URLSearchParams {
  const merged = new URLSearchParams(url.searchParams);
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
  const fromHash = new URLSearchParams(
    hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : hash
  );
  for (const [key, value] of fromHash) if (!merged.has(key)) merged.set(key, value);
  return merged;
}

/**
 * Resolves `{ code }` for a matching redirect and `null` when the popup was
 * blocked, closed or timed out. Rejects when the IdP answered with `error=` or a
 * code arrived with the wrong `state` (a forged / stale redirect), instead of
 * polling silently until the timeout.
 */
export async function authorizeWithPopup(
  authUrl: string,
  expectedState: string,
  timeoutMs = 300_000
): Promise<{ code: string } | null> {
  return new Promise((resolve, reject) => {
    const popup = window.open(authUrl, 'oauth2_popup', 'width=600,height=700');
    if (!popup) {
      resolve(null);
      return;
    }

    const deadline = Date.now() + timeoutMs;
    const check = setInterval(() => {
      try {
        if (popup.closed) {
          clearInterval(check);
          resolve(null);
          return;
        }
        const params = redirectParams(new URL(popup.location.href));
        const error = params.get('error');
        const code = params.get('code');
        const state = params.get('state');
        if (error || code) {
          clearInterval(check);
          popup.close();
          if (error) {
            const description = params.get('error_description');
            reject(
              new Error(`Authorization failed: ${error}${description ? ` (${description})` : ''}`)
            );
          } else if (state !== expectedState) {
            reject(new Error('Authorization failed: state mismatch'));
          } else if (code) {
            resolve({ code });
          }
          return;
        }
      } catch {
        // Cross-origin — popup is still on the auth server; keep polling.
      }
      if (Date.now() > deadline) {
        clearInterval(check);
        popup.close();
        resolve(null);
      }
    }, 500);
  });
}
