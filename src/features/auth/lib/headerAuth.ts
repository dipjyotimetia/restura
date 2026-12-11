import type { AuthConfig } from '@/types';

/**
 * Keep only the field a header-shaped auth type actually uses, so nothing else
 * crosses IPC when the main process applies it (GraphQL subscriptions,
 * WebSocket handshakes). Any other type becomes `none`.
 */
export function pickHeaderAuth(auth: AuthConfig): AuthConfig {
  switch (auth.type) {
    case 'bearer':
      return { type: 'bearer', ...(auth.bearer ? { bearer: auth.bearer } : {}) };
    case 'basic':
      return { type: 'basic', ...(auth.basic ? { basic: auth.basic } : {}) };
    case 'api-key':
      return { type: 'api-key', ...(auth.apiKey ? { apiKey: auth.apiKey } : {}) };
    case 'oauth2':
      return auth.oauth2
        ? {
            type: 'oauth2',
            oauth2: {
              accessToken: auth.oauth2.accessToken,
              ...(auth.oauth2.tokenType ? { tokenType: auth.oauth2.tokenType } : {}),
            },
          }
        : { type: 'oauth2' };
    default:
      return { type: 'none' };
  }
}
