import type { MqttClient } from 'mqtt';

/**
 * Report how a connect attempt ended, once: accepted (status 0), or the first error
 * or close. The request log waits for this, so a refused broker is not logged as
 * connected and the duration covers the handshake.
 */
export function onFirstConnectOutcome(
  client: Pick<MqttClient, 'on'>,
  redact: (text: string) => string,
  report: (status: number, error?: string) => void
): void {
  let reported = false;
  const once = (status: number, error?: string): void => {
    if (!reported) report(status, error);
    reported = true;
  };
  client.on('connect', () => once(0));
  client.on('error', (err: Error) => once(500, redact(err.message)));
  client.on('close', () => once(500, 'Closed before the broker accepted it'));
}
