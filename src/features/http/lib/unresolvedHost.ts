import { unresolvedHostVariable } from '@shared/variables/tokens';

/**
 * Throw before sending when a `{{var}}` is still in the resolved URL's host:
 * it would go out as a hostname and fail at DNS or the proxy ("502 Proxy
 * Error"), hiding the cause. SecretRef handles and desktop secret variables
 * (filled in later by Electron main) are left alone. The CLI applies the same
 * rule in its HTTP executor.
 */
export function assertResolvedUrlHost(
  url: string,
  secretVariables: Readonly<Record<string, unknown>> | undefined
): void {
  const name = unresolvedHostVariable(
    url,
    (n) =>
      n.startsWith('handle:') ||
      (secretVariables !== undefined && Object.hasOwn(secretVariables, n))
  );
  if (name === undefined) return;
  throw new Error(
    `Unresolved variable {{${name}}} in the URL. Select an environment that defines it, or set it in a pre-request script.`
  );
}
