import type { AuthProtocol } from '@shared/protocol/auth-capabilities';
import { AlertTriangle } from 'lucide-react';
import { useInheritedAuth } from '@/features/auth/components/InheritedAuthHint';
import { unsupportedAuthMessage } from '@/features/auth/lib/unsupportedAuthMessage';
import type { AuthConfig } from '@/types';

/**
 * Inline warning on a protocol's Auth tab when the effective auth (the
 * request's own, or the folder/collection auth it inherits) is one the protocol
 * can't apply (#894). The send is refused for these types with the same
 * message; this explains why before the user tries.
 */
export function UnsupportedAuthNotice({
  protocol,
  request,
}: {
  protocol: AuthProtocol;
  request: { id: string; auth: AuthConfig };
}) {
  const inherited = useInheritedAuth(request);
  const message = unsupportedAuthMessage(protocol, inherited?.auth ?? request.auth);
  if (!message) return null;
  return (
    <p
      role="alert"
      className="p-3 rounded-sp-card bg-warning/10 border border-warning/20 text-xs text-warning flex items-center gap-2"
      data-testid={`${protocol}-auth-unsupported-warning`}
    >
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      {inherited ? `Inherited from ${inherited.sourceName}: ${message}` : message}
    </p>
  );
}
