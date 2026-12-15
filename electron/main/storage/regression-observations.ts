import { randomUUID } from 'node:crypto';

const observations = new Map<string, { owner: number; status: number; at: number }>();
const ttl = 5 * 60_000;
const limit = 128;

export function rememberRegressionStatus(owner: number, status: number): string {
  if (observations.size >= limit) {
    const oldest = observations.keys().next().value;
    if (oldest) observations.delete(oldest);
  }
  const token = randomUUID();
  observations.set(token, { owner, status, at: Date.now() });
  return token;
}

export function regressionStatus(owner: number, token: string): number | undefined {
  const entry = observations.get(token);
  return entry?.owner === owner && Date.now() - entry.at <= ttl ? entry.status : undefined;
}

/** Claim once after native confirmation. The owner/expiry check and deletion
 * run in the same event-loop turn, before any asynchronous write. */
export function consumeRegressionStatus(owner: number, token: string): number | undefined {
  const status = regressionStatus(owner, token);
  if (status !== undefined) observations.delete(token);
  return status;
}
