import { type EnvProxy, resolveEnvProxy as resolve } from '@shared/protocol/env-proxy';

export { type EnvProxy, matchesNoProxy } from '@shared/protocol/env-proxy';

/** The `HTTP(S)_PROXY` / `NO_PROXY` proxy for `target`, read from this process. */
export function resolveEnvProxy(
  target: URL,
  env: NodeJS.ProcessEnv = process.env
): EnvProxy | undefined {
  return resolve(target, env);
}
