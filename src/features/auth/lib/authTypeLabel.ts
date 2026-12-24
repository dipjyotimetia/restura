import type { AuthType } from '@/types';

const AUTH_TYPE_LABELS: Partial<Record<AuthType, string>> = {
  basic: 'Basic',
  bearer: 'Bearer',
  'api-key': 'API Key',
  oauth2: 'OAuth 2.0',
  oauth1: 'OAuth 1.0',
  digest: 'Digest',
  'aws-signature': 'AWS Signature',
  ntlm: 'NTLM',
  wsse: 'WSSE',
};

export function authTypeLabel(type: AuthType): string {
  return AUTH_TYPE_LABELS[type] ?? type;
}
