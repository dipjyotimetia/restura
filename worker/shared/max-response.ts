import { MAX_RESPONSE_SIZE, megabytes, RESPONSE_LIMIT_MB } from '@shared/protocol/proxy-limits';

/**
 * Self-host's `MAX_RESPONSE_MB`: a whole number of MB up to the same maximum as
 * the desktop app. Unset keeps 10 MB. A wrong value stops the server at start,
 * since running with a limit nobody chose is harder to notice.
 */
export function maxResponseBytesFromEnv(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return MAX_RESPONSE_SIZE;
  const mb = Number(value);
  if (!Number.isInteger(mb) || mb < RESPONSE_LIMIT_MB.min || mb > RESPONSE_LIMIT_MB.max) {
    throw new Error(
      `MAX_RESPONSE_MB must be a whole number from ${RESPONSE_LIMIT_MB.min} to ${RESPONSE_LIMIT_MB.max}, got "${value}".`
    );
  }
  return megabytes(mb);
}
