/**
 * The reason inside a rejected Electron `invoke`, without the wrapper Electron and the
 * payload check put around it: `Error invoking remote method 'kafka:produce':
 * IpcValidationError: Invalid IPC payload for kafka:produce: record.topic: …`.
 */
export function ipcErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  return (
    err.message
      .replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
      .replace(/^Invalid IPC payload for [\w:-]+: /, '') || fallback
  );
}
