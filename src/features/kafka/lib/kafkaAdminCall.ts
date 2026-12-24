import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { getElectronAPI } from '@/lib/shared/platform';
import type { ElectronKafkaAPI } from '../../../../electron/types/electron-api';

/**
 * Run one admin IPC call. A rejected call (the payload check refusing a topic
 * name, say) reads as a failed result with its reason, so no caller is left
 * waiting on a promise that threw.
 */
export async function kafkaAdminCall<R extends { success: boolean; error?: string | undefined }>(
  call: (kafka: ElectronKafkaAPI) => Promise<R>,
  fallback: string
): Promise<{ ok: true; result: R } | { ok: false; error: string }> {
  const api = getElectronAPI();
  if (!api) return { ok: false, error: 'Electron API unavailable.' };
  try {
    const result = await call(api.kafka);
    return result.success ? { ok: true, result } : { ok: false, error: result.error ?? fallback };
  } catch (err) {
    return { ok: false, error: ipcErrorMessage(err, fallback) };
  }
}
