import { toast } from 'sonner';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { getElectronAPI } from '@/lib/shared/platform';
import type {
  KafkaPartitionControlResult,
  KafkaSeekTarget,
  KafkaTopicPartition,
} from '../../../../electron/types/electron-api';

export type { KafkaSeekTarget, KafkaTopicPartition };

type PartitionResult = { ok: true; paused: KafkaTopicPartition[] } | { ok: false; error: string };
type SeekResult = { ok: true; offset: string } | { ok: false; error: string };

const UNAVAILABLE = { ok: false as const, error: 'Electron API unavailable.' };

function failure(err: unknown, fallback: string): { ok: false; error: string } {
  return { ok: false, error: ipcErrorMessage(err, fallback) };
}

async function partitionCall(
  call: () => Promise<KafkaPartitionControlResult>,
  fallback: string
): Promise<PartitionResult> {
  try {
    const result = await call();
    if (!result.success) return { ok: false, error: result.error ?? fallback };
    return { ok: true, paused: result.pausedPartitions ?? [] };
  } catch (err) {
    // Rate-limit and validation rejections surface as thrown IPC errors.
    return failure(err, fallback);
  }
}

/** Withhold records from these partitions on the live consumer (desktop only). */
export function pauseKafkaPartitions(
  connectionId: string,
  partitions: KafkaTopicPartition[]
): Promise<PartitionResult> {
  const api = getElectronAPI();
  if (!api) return Promise.resolve(UNAVAILABLE);
  return partitionCall(
    () => api.kafka.pausePartitions({ connectionId, partitions }),
    'Pause partition failed'
  );
}

/** Resume paused partitions from the first record withheld while paused. */
export function resumeKafkaPartitions(
  connectionId: string,
  partitions: KafkaTopicPartition[]
): Promise<PartitionResult> {
  const api = getElectronAPI();
  if (!api) return Promise.resolve(UNAVAILABLE);
  return partitionCall(
    () => api.kafka.resumePartitions({ connectionId, partitions }),
    'Resume partition failed'
  );
}

/** Reposition one partition of the live consumer by offset or timestamp. */
export async function seekKafkaPartition(
  connectionId: string,
  partition: KafkaTopicPartition,
  target: KafkaSeekTarget
): Promise<SeekResult> {
  const api = getElectronAPI();
  if (!api) return UNAVAILABLE;
  try {
    const result = await api.kafka.seekConsumer({ connectionId, ...partition, target });
    if (!result.success || result.offset === undefined) {
      return { ok: false, error: result.error ?? 'Seek failed' };
    }
    return { ok: true, offset: result.offset };
  } catch (err) {
    return failure(err, 'Seek failed');
  }
}

/**
 * Pause or resume the whole live consumer. The state is kept with the
 * connection, not the panel, so it survives switching tabs and ends with the
 * subscription.
 */
export async function setKafkaConsumerPaused(connectionId: string, paused: boolean): Promise<void> {
  const api = getElectronAPI();
  if (!api) return;
  const fallback = paused ? 'Pause consumer failed' : 'Resume consumer failed';
  try {
    const result = paused
      ? await api.kafka.pauseConsumer({ connectionId })
      : await api.kafka.resumeConsumer({ connectionId });
    if (!result.success) {
      toast.error(result.error ?? fallback);
      return;
    }
  } catch (err) {
    toast.error(ipcErrorMessage(err, fallback));
    return;
  }
  const { connections, updateConsumer } = useKafkaStore.getState();
  // The subscription may have ended while the call was in flight.
  if (connections[connectionId]?.consumer.status !== 'subscribed') return;
  updateConsumer(connectionId, { paused });
}
