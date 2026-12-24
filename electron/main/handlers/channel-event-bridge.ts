import { ipcRenderer } from 'electron';

type BridgeCallback = (...args: unknown[]) => void;
type IpcListener = Parameters<typeof ipcRenderer.on>[1];

/**
 * `ipcRenderer.on` for a renderer callback, with the IpcRendererEvent stripped.
 * Returns the function that removes exactly this listener.
 *
 * The preload offers no `removeListener(channel, callback)`: contextBridge hands
 * the preload a NEW proxy for a renderer function on every call, so a callback
 * passed back for removal never equals the one that was subscribed. An API keyed
 * by callback looked right and passed unit tests (which share one realm) while
 * every listener leaked and fired again on each reconnect.
 */
export function addWrappedListener(channel: string, callback: BridgeCallback): () => void {
  const wrapper: IpcListener = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, wrapper);
  return () => {
    ipcRenderer.removeListener(channel, wrapper);
  };
}

/**
 * Build the `{ on, removeAllListeners }` pair every streaming namespace exposes,
 * guarded by a channel-name prefix allowlist. Factored out so the prefix guard —
 * a renderer-isolation boundary — is defined once instead of copy-pasted per
 * protocol. `prefix` comes from CHANNEL_PREFIXES.
 */
export function channelEventBridge(prefix: string) {
  return {
    on: (channel: string, callback: BridgeCallback): (() => void) => {
      if (!channel.startsWith(prefix)) return () => undefined;
      return addWrappedListener(channel, callback);
    },
    removeAllListeners: (channel: string) => {
      if (!channel.startsWith(prefix)) return;
      ipcRenderer.removeAllListeners(channel);
    },
  };
}
