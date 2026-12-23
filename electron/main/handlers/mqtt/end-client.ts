/**
 * Ending an mqtt.js client without hanging on unacked QoS 1/2 messages.
 */
import type { MqttClient } from 'mqtt';
import { reportCancelledConnect } from './connect-outcome';

/**
 * How long a graceful end (DISCONNECT after in-flight QoS 1/2 acks drain) may
 * take before the socket is torn down regardless. Exported for tests.
 */
export const MQTT_GRACEFUL_END_TIMEOUT_MS = 2000;

/** Ends an MQTT client, bounding a graceful end so it can never hang. */
export function endMqttClient(client: MqttClient, force = true): Promise<void> {
  // A graceful end waits for mqtt.js's 'outgoingEmpty', which never fires once
  // the link is down (reconnect is cancelled below). With no live link there
  // is no DISCONNECT to send anyway, so end forcibly.
  const graceful = !force && client.connected === true;
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      resolve();
    };
    try {
      reportCancelledConnect(client);
      client.removeAllListeners();
      // removeAllListeners also strips mqtt.js's own close listener that clears
      // the connack timer; if it later fires, an 'error' with no listener would
      // surface as an uncaught exception. Keep a no-op sink attached.
      client.on('error', () => {});
      if (graceful) {
        // Unacked QoS 1/2 messages can hold the graceful end open forever if
        // the link drops mid-wait. Bound it, then drop the socket: a second
        // end(true) is ignored while mqtt.js is already disconnecting.
        timer = setTimeout(() => {
          timer = undefined;
          try {
            (client as unknown as { stream?: { destroy?: () => void } }).stream?.destroy?.();
          } catch {
            // Already torn down.
          }
          resolve();
        }, MQTT_GRACEFUL_END_TIMEOUT_MS);
      }
      client.end(!graceful, undefined, done);
    } catch {
      done();
    }
  });
}
