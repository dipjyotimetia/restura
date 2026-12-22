/** Reads a secret version over Secret Manager's REST API, which any HTTP(S) proxy can carry. */

const VERSIONS_URL = 'https://secretmanager.googleapis.com/v1';

/** The part of google-auth-library's `GoogleAuth` this needs. */
export interface GoogleRequester {
  request<T>(options: { url: string; signal?: AbortSignal }): Promise<{ data: T }>;
}

export const GOOGLE_SECRET_SCOPES = ['https://www.googleapis.com/auth/cloud-platform'];

/** The secret's text; empty when the version has none. */
export async function accessGoogleSecret(
  auth: GoogleRequester,
  secret: { projectId: string; secretId: string; version?: string | undefined },
  signal?: AbortSignal
): Promise<string> {
  const path = ['projects', secret.projectId, 'secrets', secret.secretId, 'versions']
    .concat(secret.version ?? 'latest')
    .map(encodeURIComponent)
    .join('/');
  const { data } = await auth.request<{ payload?: { data?: string } }>({
    url: `${VERSIONS_URL}/${path}:access`,
    ...(signal ? { signal } : {}),
  });
  const encoded = data.payload?.data ?? '';
  return new TextDecoder().decode(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)));
}
