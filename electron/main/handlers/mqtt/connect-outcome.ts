import type { MqttClient } from 'mqtt';

type Client = Pick<MqttClient, 'on'>;

/** Attempts the broker has not answered yet. */
const unanswered = new WeakMap<Client, (status: number, error?: string) => void>();

/**
 * Report how a connect attempt ended, once: accepted (status 0), or the first error
 * or close. The request log waits for this, so a refused broker is not logged as
 * connected and the duration covers the handshake.
 */
export function onFirstConnectOutcome(
  client: Client,
  redact: (text: string) => string,
  report: (status: number, error?: string) => void
): void {
  unanswered.set(client, report);
  const once = (status: number, error?: string): void => {
    if (unanswered.delete(client)) report(status, error);
  };
  client.on('connect', () => once(0));
  client.on('error', (err: Error) => once(500, redact(err.message)));
  client.on('close', () => once(500, 'Closed before the broker accepted it'));
}

/** Call before a client loses its listeners: an attempt still waiting is logged as cancelled. */
export function reportCancelledConnect(client: Client): void {
  const report = unanswered.get(client);
  if (unanswered.delete(client)) report?.(500, 'Cancelled before the broker answered');
}

/**
 * mqtt.js reports a CONNACK refusal as `Connection refused: <reason>` with the
 * numeric reason code, and suppresses its reconnect (unless
 * `reconnectOnConnackError`, never set here): the close that follows is final.
 */
export function isConnackRefusal(err: Error): boolean {
  const code: unknown = (err as { code?: unknown }).code;
  return typeof code === 'number' && err.message.startsWith('Connection refused');
}
