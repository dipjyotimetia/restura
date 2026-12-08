import { readFile } from 'node:fs/promises';
import { externalSecretProfileListSchema } from '@shared/secrets/external-secret-profile';
import { load } from 'js-yaml';
import { z } from 'zod';
import { createSdkExternalSecretResolver } from './external-secret-providers.js';

/**
 * The same profile schema the desktop app validates against (parity): strict
 * per-provider shapes, so a typo'd key is an error rather than silently dropped.
 */
const configSchema = z.object({ profiles: externalSecretProfileListSchema.min(1) });

/** Load explicitly selected, credential-free profile metadata. */
export async function loadExternalSecretResolver(path: string | undefined) {
  if (!path) return undefined;
  const parsed = configSchema.parse(load(await readFile(path, 'utf8')));
  const ids = new Set<string>();
  for (const profile of parsed.profiles) {
    if (ids.has(profile.id))
      throw new Error(`External secret profile id is duplicated: ${profile.id}`);
    ids.add(profile.id);
  }
  return createSdkExternalSecretResolver(parsed.profiles);
}
