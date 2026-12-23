/**
 * Push a capture session to the running Restura desktop app over the loopback
 * bridge. The `{ port, token }` pairing is stored in `chrome.storage.local` by
 * the options page; we POST to `http://127.0.0.1:<port>/ingest` with the bearer
 * token. The token never leaves the extension except over loopback.
 */
import type { CaptureSession } from '@shared/capture/types';

interface Pairing {
  port: number;
  token: string;
}

const KEY = 'restura:bridge:pairing';

/**
 * Parse the `<port>:<token>` pairing code the desktop app displays. Owning the
 * format here (next to the Pairing type + storage) keeps the code shape and the
 * stored shape from drifting apart. Returns null on a malformed code.
 */
export function parsePairingCode(raw: string): Pairing | null {
  const match = /^(\d{2,5}):([A-Za-z0-9_-]{20,})$/.exec(raw.trim());
  const port = Number(match?.[1]);
  if (!match?.[2] || port < 1 || port > 65_535) return null;
  return { port, token: match[2] };
}

export async function getPairing(): Promise<Pairing | null> {
  const out = await chrome.storage.local.get(KEY);
  return (out[KEY] as Pairing | undefined) ?? null;
}

export async function setPairing(pairing: Pairing): Promise<void> {
  await chrome.storage.local.set({ [KEY]: pairing });
}

/**
 * The part of a session the desktop app imports: a collection holds requests, so
 * responses and frames would only push a large capture over the bridge's limit.
 */
export function toBridgeSession(session: CaptureSession): CaptureSession {
  return {
    ...session,
    exchanges: session.exchanges.map(({ response: _response, frames: _frames, ...ex }) => ex),
  };
}

const REJECTIONS: Record<number, string> = {
  401: 'The pairing code is out of date. Copy the current one from Restura desktop and pair again.',
  413: 'The capture is too large to send. Filter the list and send fewer requests.',
  503: 'Restura desktop has no open window to receive the capture.',
};

export async function sendToDesktop(session: CaptureSession): Promise<void> {
  const pairing = await getPairing();
  if (!pairing) throw new Error('Not paired with Restura desktop yet. Open "Pair desktop" first.');
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${pairing.port}/ingest`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${pairing.token}`,
      },
      body: JSON.stringify({ session: toBridgeSession(session), name: 'Captured Session' }),
    });
  } catch {
    // The port and token change each time the bridge starts.
    throw new Error(
      `No answer from Restura desktop on port ${pairing.port}. Start its capture bridge and pair with the new code.`
    );
  }
  if (!res.ok) {
    throw new Error(
      REJECTIONS[res.status] ?? `Restura desktop rejected the session (${res.status}).`
    );
  }
}
