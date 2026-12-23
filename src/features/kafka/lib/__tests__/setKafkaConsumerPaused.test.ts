import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setKafkaConsumerPaused } from '@/features/kafka/lib/partitionControl';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';

const pauseConsumer = vi.fn();
const resumeConsumer = vi.fn();
const paused = (id: string) => useKafkaStore.getState().connections[id]?.consumer.paused;

describe('setKafkaConsumerPaused', () => {
  let id = '';
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(toast, 'error').mockReturnValue('t');
    Object.defineProperty(window, 'electron', {
      value: { isElectron: true, kafka: { pauseConsumer, resumeConsumer } },
      configurable: true,
    });
    id = useKafkaStore.getState().createConnection();
    useKafkaStore.getState().updateConsumer(id, { status: 'subscribed' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, 'electron', { value: undefined, configurable: true });
  });

  it('keeps the paused state with the connection until resumed or the subscription ends', async () => {
    pauseConsumer.mockResolvedValue({ success: true });
    resumeConsumer.mockResolvedValue({ success: true });
    await setKafkaConsumerPaused(id, true);
    expect(paused(id)).toBe(true);
    await setKafkaConsumerPaused(id, false);
    expect(paused(id)).toBe(false);
    await setKafkaConsumerPaused(id, true);
    useKafkaStore.getState().updateConsumer(id, { status: 'idle' });
    expect(paused(id)).toBeUndefined();
  });

  it('leaves the state alone and says why when the call is refused or throws', async () => {
    pauseConsumer.mockResolvedValueOnce({ success: false, error: 'No active consumer' });
    await setKafkaConsumerPaused(id, true);
    expect(toast.error).toHaveBeenLastCalledWith('No active consumer');
    pauseConsumer.mockResolvedValueOnce({ success: false });
    await setKafkaConsumerPaused(id, true);
    expect(toast.error).toHaveBeenLastCalledWith('Pause consumer failed');
    resumeConsumer.mockRejectedValueOnce(new Error('rate limited'));
    await setKafkaConsumerPaused(id, false);
    expect(toast.error).toHaveBeenLastCalledWith('rate limited');
    expect(paused(id)).toBeUndefined();
  });

  it('ignores an answer that arrives after the subscription ended', async () => {
    pauseConsumer.mockImplementation(async () => {
      useKafkaStore.getState().updateConsumer(id, { status: 'idle' });
      return { success: true };
    });
    await setKafkaConsumerPaused(id, true);
    expect(paused(id)).toBeUndefined();
  });
});
