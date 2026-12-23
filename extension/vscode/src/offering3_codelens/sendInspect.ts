import { JSON_SCHEMA, load } from 'js-yaml';
import { loadEnv } from '../../../../cli/src/runner/envLoader';
import { executeHttpProxy } from '../../../../shared/protocol/http-proxy';
import type { NormalizedResponse } from '../../../../shared/protocol/types';
import { createNodeFetcher } from '../util/nodeFetcher';
import { isRecord } from '../util/oc';
import { findCollectionRoot } from '../workspace/collectionLocate';
import { loadRequestContext, type RequestContext } from '../workspace/requestContext';
import { mapRequestToSpec } from './ocRequestMapper';

export interface SendOptions {
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
  /** Path to an env file; '' = none. */
  envFile: string;
  /** The collection environment to use; the first one when absent. */
  environment?: string | undefined;
  /** Cancels the request. */
  signal?: AbortSignal;
}

export type SendOutcome =
  | { ok: true; response: NormalizedResponse; warnings: string[]; url: string }
  | { ok: false; error: string; warnings: string[] };

/**
 * Send a single OpenCollection HTTP or GraphQL request through the shared protocol core
 * (SSRF guard, header policy, body builder, redirect follower) using the Node
 * extension host as the fetcher backend. Variables come from the env file, the
 * collection's environment and the folders above the request, and so
 * does the auth of a request that has none of its own.
 */
export async function sendRequest(
  filePath: string,
  text: string,
  opts: SendOptions
): Promise<SendOutcome> {
  let doc: unknown;
  try {
    doc = load(text, { schema: JSON_SCHEMA });
  } catch (err) {
    return { ok: false, error: `Invalid YAML: ${(err as Error).message}`, warnings: [] };
  }

  const warnings: string[] = [];
  let envVars: Record<string, string> = {};
  if (opts.envFile) {
    try {
      // The CLI's own reader, so a file means the same to Send and Run test.
      const unset: string[] = [];
      envVars = await loadEnv(opts.envFile, {
        expandEnvVars: true,
        onUnset: (name) => unset.push(name),
      });
      if (unset.length > 0) {
        warnings.push(
          `The env file uses ${unset.map((name) => `\${${name}}`).join(', ')}, which VS Code's environment does not have; sent as empty.`
        );
      }
    } catch (err) {
      warnings.push(`Could not read the restura.env file: ${(err as Error).message}`);
    }
  }
  const root = findCollectionRoot(filePath);
  const context: RequestContext = root
    ? loadRequestContext(filePath, root, envVars, opts.environment)
    : { vars: envVars };

  let mapped: ReturnType<typeof mapRequestToSpec>;
  try {
    mapped = mapRequestToSpec(doc, context);
  } catch (err) {
    return { ok: false, error: (err as Error).message, warnings };
  }
  warnings.push(...mapped.warnings);
  if (isRecord(doc) && isRecord(doc.runtime) && Array.isArray(doc.runtime.scripts)) {
    if (doc.runtime.scripts.length > 0) {
      warnings.push('Send does not run scripts or tests. Use "Run test" for those.');
    }
  }

  const fetcher = createNodeFetcher({
    allowLocalhost: opts.allowLocalhost,
    allowPrivateIPs: opts.allowPrivateIPs,
  });
  const result = await executeHttpProxy(mapped.spec, fetcher, {
    allowLocalhost: opts.allowLocalhost,
    allowPrivateIPs: opts.allowPrivateIPs,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });

  if (result.ok) {
    return { ok: true, response: result.response, warnings, url: mapped.spec.url };
  }
  return { ok: false, error: result.payload.error, warnings };
}
