import { REQUEST_DENY } from '@shared/protocol/header-policy';

const REASONS: Record<string, string> = {
  host: 'Host always comes from the URL.',
  'content-length': 'Content-Length is worked out from the body.',
  'transfer-encoding': 'Transfer-Encoding is worked out from the body.',
  'proxy-authorization': 'Set the proxy sign-in with the proxy, in Settings → Proxy.',
};

/** Why a header row is left out of the request, or undefined when it is sent. */
export function unsentHeaderReason(name: string): string | undefined {
  const lower = name.trim().toLowerCase();
  if (!REQUEST_DENY.has(lower)) return undefined;
  return REASONS[lower] ?? `${name.trim()} belongs to the connection, which Restura manages.`;
}
