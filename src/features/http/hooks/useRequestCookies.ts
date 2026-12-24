import { resolveInheritedAuthFor } from '@/features/auth/lib/resolveInheritedAuthFor';
import { resolveEffectiveSettings } from '@/features/http/lib/effectiveSettings';
import { planRequestCookies, type RequestCookiePlan } from '@/features/http/lib/requestCookies';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import {
  buildActiveRequestVariableResolution,
  collectionScopedResolver,
} from '@/lib/shared/activeRequestScopes';
import { useActiveTab } from '@/store/selectors';
import { useSettingsStore } from '@/store/useSettingsStore';

/**
 * The cookies the open HTTP or GraphQL request sends, or undefined when the open
 * tab does not use the cookie jar. Worked out on every render: it is one pass over
 * the jar, and the clock (expiry) is part of the answer.
 */
export function useRequestCookies(): RequestCookiePlan | undefined {
  const tab = useActiveTab();
  const cookies = useCookieStore((s) => s.cookies);
  const settings = useSettingsStore((s) => s.settings);
  // Renders again when the variables this tab can use change.
  useVariableStatus();

  if (tab?.request.type !== 'http') return undefined;
  if (tab.modeOverride && tab.modeOverride !== 'graphql') return undefined;
  const { request } = tab;
  const variables = buildActiveRequestVariableResolution();
  const auth = resolveInheritedAuthFor(request)?.auth ?? request.auth;
  return planRequestCookies(
    { ...request, auth },
    {
      values: variables.values,
      secretVariables: variables.secretVariables,
      secretNames: variables.sendSecretNames,
      resolveVariables: collectionScopedResolver(variables.collectionId),
    },
    cookies,
    resolveEffectiveSettings(request.settings, settings).disableCookieJar === true,
    Date.now()
  );
}
