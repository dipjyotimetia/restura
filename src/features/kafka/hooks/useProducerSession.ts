import { useState } from 'react';
import { getElectronAPI } from '@/lib/shared/platform';
import type { ElectronKafkaAPI } from '../../../../electron/types/electron-api';

interface ProducerSession {
  busy: boolean;
  message: string | null;
  streamOpen: boolean;
  transactionActive: boolean;
}

const IDLE: ProducerSession = {
  busy: false,
  message: null,
  streamOpen: false,
  transactionActive: false,
};

type Operation = (
  kafka: ElectronKafkaAPI
) => Promise<{ success: boolean; error?: string; message?: string }>;

/**
 * Batch / stream / transaction session of one connection. The producer panel
 * stays mounted when the user switches between Kafka tabs, so sessions are kept
 * per connection id: a transaction open on one cluster must neither look active
 * on another nor be forgotten when the user comes back to commit it.
 */
export function useProducerSession(connectionId: string) {
  const [sessions, setSessions] = useState<Readonly<Record<string, ProducerSession>>>({});
  const update = (patch: Partial<ProducerSession>): void =>
    setSessions((current) => ({
      ...current,
      [connectionId]: { ...(current[connectionId] ?? IDLE), ...patch },
    }));

  const api = getElectronAPI()?.kafka;
  /** Run an operation, tracking `busy` (callers disable on it); resolves to whether it succeeded. */
  const run = async (operation: Operation): Promise<boolean> => {
    if (!api) return false;
    update({ busy: true });
    try {
      const result = await operation(api);
      update({
        message: result.success
          ? (result.message ?? 'Operation completed.')
          : (result.error ?? 'Operation failed.'),
      });
      return result.success;
    } catch (error) {
      update({ message: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      update({ busy: false });
    }
  };

  return { ...(sessions[connectionId] ?? IDLE), available: api !== undefined, run, update };
}
