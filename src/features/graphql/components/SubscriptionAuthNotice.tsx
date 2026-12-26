import { UnappliedAuthNotice } from '@/features/auth/components/editors/UnappliedAuthNotice';
import { useInheritedAuth } from '@/features/auth/components/InheritedAuthHint';
import {
  buildSubscriptionHandshake,
  type SubscriptionHandshake,
} from '@/features/graphql/lib/subscriptionAuth';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { isElectron } from '@/lib/shared/platform';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import type { HttpRequest } from '@/types';

/**
 * Auth-tab note for subscription documents: where the credentials go when that
 * limits which servers can read them, plus an {@link UnappliedAuthNotice} for
 * anything configured that the subscription can't send (#882).
 */
export function SubscriptionAuthNotice({ request }: { request: HttpRequest }) {
  const inherited = useInheritedAuth(request);
  const resolveVariables = useEnvironmentStore((s) => s.resolveVariables);
  const desktop = isElectron();
  const { values, secretVariables, sendSecretNames } = buildActiveRequestVariableResolution();
  // This renders: a credential the handshake refuses is reported, not thrown.
  let handshake: Pick<SubscriptionHandshake, 'unapplied' | 'mainSide' | 'credentialed'>;
  try {
    handshake = buildSubscriptionHandshake({
      request,
      ...(inherited ? { inheritedAuth: inherited.auth } : {}),
      values,
      secretVariables,
      secretNames: sendSecretNames,
      resolveVariables,
      desktop,
    });
  } catch (error) {
    handshake = {
      unapplied: [error instanceof Error ? error.message : 'Subscription failed'],
      credentialed: false,
    };
  }
  const { unapplied, mainSide, credentialed } = handshake;
  const auth = request.auth.type === 'none' ? inherited?.auth : request.auth;
  const inQuery = auth?.type === 'api-key' && auth.apiKey?.in === 'query';
  // The browser can only put header auth in connection_init; graphql-sse sends real headers.
  const initOnly =
    !desktop && request.graphqlSubscriptionProtocol !== 'graphql-sse' && credentialed && !inQuery;
  const keychainOnly = desktop && mainSide !== undefined;
  if (!initOnly && !keychainOnly && unapplied.length === 0) return null;

  return (
    <div className="mb-4 space-y-2 text-sp-12 text-sp-muted" data-testid="subscription-auth-notice">
      {initOnly && (
        <p>
          A browser can’t set WebSocket headers, so these credentials go in the connection_init
          message.
        </p>
      )}
      {keychainOnly && (
        <p data-testid="subscription-keychain-handshake-only">
          Secrets from the keychain go only in the connection headers. They are not included in the
          connection_init message, so a server that reads credentials there won’t see them.
        </p>
      )}
      {unapplied.map((message) => (
        <UnappliedAuthNotice key={message} message={message} testId="subscription-unapplied-auth" />
      ))}
    </div>
  );
}
