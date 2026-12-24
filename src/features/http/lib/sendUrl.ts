import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { applyPathVariables } from '@shared/protocol/path-variables';
import { assertResolvedUrlHost } from '@/features/http/lib/unresolvedHost';
import type { HttpRequest } from '@/types';

/**
 * The URL a send goes to, before the query rows are added. Shared by the executor
 * and the cookie manager, so both match cookies against the same address.
 *
 * `:name` path segments take their resolved values (the CLI's and codegen's rule); a
 * desktop secret token stays verbatim for Electron main. A scheme-less URL gets the
 * URL bar's scheme: http:// for loopback, https:// otherwise.
 */
export function resolveSendUrl(
  request: Pick<HttpRequest, 'url' | 'pathVariables' | 'settings'>,
  resolve: (text: string, field: string) => string,
  secretVariables: Readonly<Record<string, unknown>> | undefined
): string {
  const url = withDefaultScheme(
    applyPathVariables(resolve(request.url, 'URL'), request.pathVariables, {
      resolve: (row) => resolve(row.value, `path variable "${row.key}"`),
      encode: request.settings?.encodeUrlAutomatically !== false,
      keepToken: (name) => secretVariables !== undefined && Object.hasOwn(secretVariables, name),
    })
  );
  assertResolvedUrlHost(url, secretVariables);
  return url;
}
