import { ipcRenderer } from 'electron';

/** An `ipcRenderer.invoke` wrapper with the signature of the `ElectronAPI` method it implements. */
export function invoke<TMethod extends (...args: never[]) => Promise<unknown>>(
  channel: string
): (...args: Parameters<TMethod>) => Promise<Awaited<ReturnType<TMethod>>> {
  return (...args) => ipcRenderer.invoke(channel, ...args);
}

/** The fire-and-forget counterpart of {@link invoke}. */
export function send<TMethod extends (...args: never[]) => void>(
  channel: string
): (...args: Parameters<TMethod>) => void {
  return (...args) => ipcRenderer.send(channel, ...args);
}
