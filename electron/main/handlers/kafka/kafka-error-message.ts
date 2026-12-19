import { errorMessage } from '../../ipc/ipc-utils';
import { KafkaBrokerGuardError } from '../../security/kafka-socket-factory';

/** How deep the `cause` / `errors` chain is searched; library wrappers nest two or three levels. */
const MAX_DEPTH = 6;

function findGuardError(err: unknown, depth: number): KafkaBrokerGuardError | undefined {
  if (err instanceof KafkaBrokerGuardError) return err;
  if (!(err instanceof Error) || depth >= MAX_DEPTH) return undefined;
  const nested = [err.cause, ...(err instanceof AggregateError ? err.errors : [])];
  for (const inner of nested) {
    const found = findGuardError(inner, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * The message the renderer sees for a Kafka error. `@platformatic/kafka`
 * wraps a refused broker dial (`Connection to host:port failed.`, then
 * `Cannot connect to any broker.`), so the broker guard's reason and the
 * setting that decides it would be lost in `err.message`; it is appended here.
 */
export function kafkaErrorMessage(err: unknown): string {
  const message = errorMessage(err);
  const guard = findGuardError(err, 0);
  if (!guard || message.includes(guard.message)) return message;
  return `${message} ${guard.message}`;
}
