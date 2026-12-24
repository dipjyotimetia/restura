import { findInErrorChain, messageWithRootCause } from '@shared/protocol/error-chain';
import { errorMessage } from '../../ipc/ipc-utils';
import { KafkaBrokerGuardError } from '../../security/kafka-socket-factory';
import { ProxyTunnelError } from '../../security/proxy-tunnel';

const isDialError = (err: Error): err is KafkaBrokerGuardError | ProxyTunnelError =>
  err instanceof KafkaBrokerGuardError || err instanceof ProxyTunnelError;

/**
 * The message the renderer sees for a Kafka error. `@platformatic/kafka`
 * wraps a refused broker dial (`Connection to host:port failed.`, then
 * `Cannot connect to any broker.`), so the reason from the broker guard or the
 * proxy, and the setting that decides it, would be lost in `err.message`; it is
 * appended here.
 */
export function kafkaErrorMessage(err: unknown): string {
  const message = errorMessage(err);
  const cause = findInErrorChain(err, isDialError);
  // Any other failure ends in a plain cause: `metadata failed 4 times. connect
  // ECONNREFUSED 127.0.0.1:9092`.
  if (!cause) return err instanceof Error ? messageWithRootCause(err) : message;
  return message.includes(cause.message) ? message : `${message} ${cause.message}`;
}
