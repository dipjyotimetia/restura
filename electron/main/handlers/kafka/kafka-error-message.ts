import { findInErrorChain } from '@shared/protocol/error-chain';
import { errorMessage } from '../../ipc/ipc-utils';
import { KafkaBrokerGuardError } from '../../security/kafka-socket-factory';

const isGuardError = (err: Error): err is KafkaBrokerGuardError =>
  err instanceof KafkaBrokerGuardError;

/**
 * The message the renderer sees for a Kafka error. `@platformatic/kafka`
 * wraps a refused broker dial (`Connection to host:port failed.`, then
 * `Cannot connect to any broker.`), so the broker guard's reason and the
 * setting that decides it would be lost in `err.message`; it is appended here.
 */
export function kafkaErrorMessage(err: unknown): string {
  const message = errorMessage(err);
  const guard = findInErrorChain(err, isGuardError);
  if (!guard || message.includes(guard.message)) return message;
  return `${message} ${guard.message}`;
}
