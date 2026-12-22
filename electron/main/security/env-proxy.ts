import { type EnvProxy, resolveEnvProxy as resolve } from '@shared/protocol/env-proxy';
import { isLoopbackAddress } from '@shared/protocol/url-validation';

export { type EnvProxy, matchesNoProxy } from '@shared/protocol/env-proxy';

/**
 * The `HTTP(S)_PROXY` / `NO_PROXY` proxy for `target`, read from this process.
 * Never for loopback, as in the CLI and self-host: a company proxy cannot reach
 * a server on this machine.
 */
export function resolveEnvProxy(
  target: URL,
  env: NodeJS.ProcessEnv = process.env
): EnvProxy | undefined {
  return isLoopbackAddress(target.hostname) ? undefined : resolve(target, env);
}
