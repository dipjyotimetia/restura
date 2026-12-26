/**
 * Settings card: start/stop the browser-capture desktop bridge and surface the
 * pairing code the user pastes into the Restura capture extension. Desktop-only
 * (the bridge binds a loopback listener the web build can't). The token is shown
 * only here, in the trusted renderer, and never travels over the HTTP surface.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getElectronAPI } from '@/lib/shared/platform';

export function CaptureBridgeCard() {
  const [running, setRunning] = useState(false);
  const [port, setPort] = useState<number | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const res = await getElectronAPI()?.capture.bridgeStatus();
    if (res?.ok) {
      setRunning(res.status.running);
      setPort(res.status.port ?? null);
    }
  }, []);

  useEffect(() => {
    if (hasCapability('capture.desktopBridge')) void refresh();
  }, [refresh]);

  const start = async () => {
    setBusy(true);
    try {
      const res = await getElectronAPI()?.capture.startBridge();
      if (res?.ok) {
        setRunning(true);
        setPort(res.status.port ?? null);
        setToken(res.token ?? null);
      } else {
        toast.error('Could not start capture bridge', { description: res?.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await getElectronAPI()?.capture.stopBridge();
      setRunning(false);
      setToken(null);
      setPort(null);
    } finally {
      setBusy(false);
    }
  };

  if (!hasCapability('capture.desktopBridge')) return null;

  const pairingCode = port != null && token ? `${port}:${token}` : null;

  return (
    <section className="mt-8">
      <div className="flex min-h-5 items-center gap-1">
        <h2 data-setting-title className="text-sp-13 font-semibold text-sp-text">
          Browser capture bridge
        </h2>
        <HelpTip label="Browser capture bridge">
          Imports browser traffic captured with the Restura capture extension. Start the bridge,
          then paste the pairing code into the extension's options page. Each start makes a new
          code.
        </HelpTip>
      </div>

      <div className="mt-2 flex items-center gap-3">
        <Button
          variant="outline"
          size="sm"
          loading={busy}
          onClick={() => void (running ? stop() : start())}
        >
          {running ? 'Stop bridge' : 'Start bridge'}
        </Button>
        {running && (
          <span className="text-sp-12 text-sp-muted">Listening on 127.0.0.1:{port ?? '…'}</span>
        )}
      </div>

      {pairingCode && (
        <div className="mt-3 flex items-center gap-2">
          <span className="shrink-0 text-sp-12 text-sp-muted">Pairing code</span>
          <code className="min-w-0 flex-1 truncate rounded-sp-btn bg-sp-surface-lo px-2 py-1 font-mono text-sp-12">
            {pairingCode}
          </code>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(pairingCode);
              toast.success('Pairing code copied');
            }}
          >
            Copy code
          </Button>
        </div>
      )}
    </section>
  );
}
