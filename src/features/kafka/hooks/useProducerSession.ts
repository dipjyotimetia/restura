import { create } from 'zustand';
import { getElectronAPI } from '@/lib/shared/platform';
import type { ElectronKafkaAPI } from '../../../../electron/types/electron-api';
import { useKafkaStore } from '../store/useKafkaStore';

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
 * Kept outside the panel, by connection id: the broker holds a transaction open
 * while the user works in another tab, so the panel must still offer to commit
 * or abort it when it is mounted again.
 */
const useSessions = create<Readonly<Record<string, ProducerSession>>>()(() => ({}));

// Losing the connection aborts its transaction and stream in the main process.
useKafkaStore.subscribe(({ connections }, previous) => {
  if (connections === previous.connections) return;
  const sessions = useSessions.getState();
  const live = Object.entries(sessions).filter(
    ([id]) => !previous.connections[id] || connections[id]?.status === 'connected'
  );
  if (live.length < Object.keys(sessions).length) {
    useSessions.setState(Object.fromEntries(live), true);
  }
});

/** Batch / stream / transaction session of one connection. */
export function useProducerSession(connectionId: string) {
  const session = useSessions((sessions) => sessions[connectionId]) ?? IDLE;
  const update = (patch: Partial<ProducerSession>): void =>
    useSessions.setState((sessions) => ({
      [connectionId]: { ...(sessions[connectionId] ?? IDLE), ...patch },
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

  return { ...session, available: api !== undefined, run, update };
}
