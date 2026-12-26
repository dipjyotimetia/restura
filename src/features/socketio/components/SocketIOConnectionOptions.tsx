import { useId } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { OptionSection, OptionsPane, OptionToggle } from '@/components/shared/StreamSplit';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/spatial';
import { parseAuthJson } from '@/features/socketio/lib/socketioAuth';
import {
  type SocketIOConnection,
  type SocketIOTransport,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { isElectron } from '@/lib/shared/platform';

const TRANSPORTS: SocketIOTransport[] = ['websocket', 'polling'];
const TRANSPORT_LABELS: Record<SocketIOTransport, string> = {
  websocket: 'WebSocket',
  polling: 'HTTP polling',
};

/** How many options differ from a fresh connection — drives the Options toggle count. */
export function countConfiguredOptions(c: SocketIOConnection): number {
  return (
    (c.authMode === 'json'
      ? c.authJson.trim() && c.authJson.trim() !== '{}'
        ? 1
        : 0
      : c.auth.length) +
    c.query.length +
    c.extraHeaders.length +
    (c.path && c.path !== '/socket.io' ? 1 : 0) +
    (c.transports.length === 1 ? 1 : 0) +
    (c.autoReconnect ? 0 : 1)
    // forceNew is not counted (or offered): every connect already creates a
    // fresh Manager, so the saved option has no effect (capabilities/socketio.ts).
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="flex flex-col gap-1">
      <span className="sp-label">{label}</span>
      <DraftNumberInput
        id={id}
        min={min}
        max={max}
        step={step}
        value={value}
        toSaved={(typed) => {
          // Integer fields (step 1) must stay integers — the desktop IPC schema rejects fractions.
          const n = step === 1 ? Math.round(typed) : typed;
          return Math.min(max, Math.max(min, n));
        }}
        onValueChange={onChange}
        className="h-7 w-28 px-2 font-mono text-sp-12"
      />
    </label>
  );
}

/**
 * Options of a Socket.IO connection (SIO-3/4): handshake auth (key/value or
 * JSON), query, headers, path, transports, reconnecting and timeout (forceNew is
 * not offered: every connect already creates a new manager). Edited while
 * disconnected; persisted with the connection (templates stored unresolved).
 */
export function SocketIOConnectionOptions({
  connection,
  live = false,
}: {
  connection: SocketIOConnection;
  /** Connecting or connected: the options were read at connect time, so they are locked. */
  live?: boolean;
}) {
  const { setKv, update } = useSocketIOStore(
    useShallow((s) => ({ setKv: s.setKv, update: s.updateConnectionField }))
  );
  const id = connection.id;
  const authJsonError =
    connection.authMode === 'json' && !/\{\{/.test(connection.authJson)
      ? (() => {
          const parsed = parseAuthJson(connection.authJson);
          return parsed.ok ? null : parsed.error;
        })()
      : null;
  const headersIgnoredOnWeb =
    !isElectron() &&
    connection.extraHeaders.length > 0 &&
    !connection.transports.every((t) => t === 'polling');

  const toggleTransport = (t: SocketIOTransport, on: boolean) => {
    const next = on
      ? TRANSPORTS.filter((x) => x === t || connection.transports.includes(x))
      : connection.transports.filter((x) => x !== t);
    // At least one transport is required.
    if (next.length > 0) update(id, 'transports', next);
  };

  return (
    <OptionsPane>
      {live && <p className="text-sp-12 text-sp-muted">Disconnect to change these options.</p>}
      <fieldset disabled={live} className="contents" data-testid="socketio-connection-options">
        <OptionSection
          title="Auth"
          aside={
            <Segmented
              size="sm"
              className="ml-2"
              ariaLabel="Auth format"
              disabled={live}
              value={connection.authMode}
              onChange={(mode) => update(id, 'authMode', mode)}
              options={[
                { value: 'kv', label: 'Key/value' },
                { value: 'json', label: 'JSON' },
              ]}
            />
          }
        >
          {connection.authMode === 'kv' ? (
            // Key/value auth is sent as typed — no {{var}} resolution.
            <KeyValueTable
              items={connection.auth}
              onChange={(items) => setKv(id, 'auth', items)}
              itemLabel="auth field"
              addLabel="Add auth field"
            />
          ) : (
            <>
              <textarea
                value={connection.authJson}
                onChange={(e) => update(id, 'authJson', e.target.value)}
                placeholder={'{ "token": "{{token}}", "user": { "id": 1 } }'}
                aria-label="Auth payload (JSON)"
                spellCheck={false}
                className="block h-28 w-full resize-y rounded-sp-btn bg-sp-field p-3 font-mono text-sp-12 text-sp-text outline-none placeholder:text-sp-dim focus-visible:ring-2 focus-visible:ring-sp-accent"
              />
              {authJsonError && (
                <p className="text-sp-12 text-danger">JSON error: {authJsonError}</p>
              )}
            </>
          )}
        </OptionSection>

        <OptionSection title="Query params">
          <KeyValueTable
            items={connection.query}
            onChange={(items) => setKv(id, 'query', items)}
            itemLabel="query param"
            addLabel="Add query param"
          />
        </OptionSection>

        <OptionSection title="Headers">
          <KeyValueTable
            items={connection.extraHeaders}
            onChange={(items) => setKv(id, 'extraHeaders', items)}
            itemLabel="header"
            addLabel="Add header"
          />
          {headersIgnoredOnWeb && (
            <p className="text-sp-12 text-warning">
              Browsers do not send custom headers over WebSocket. Use only HTTP polling, or the
              desktop app.
            </p>
          )}
        </OptionSection>

        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <label className="flex flex-col gap-1">
            <span className="sp-label">Path</span>
            <Input
              value={connection.path}
              onChange={(e) => update(id, 'path', e.target.value)}
              onBlur={(e) => {
                const v = e.target.value.trim();
                update(id, 'path', !v ? '/socket.io' : v.startsWith('/') ? v : `/${v}`);
              }}
              placeholder="/socket.io"
              aria-label="Engine.IO path"
              className="h-7 w-40 px-2 font-mono text-sp-12"
            />
          </label>
          <NumberField
            label="Timeout (ms)"
            value={connection.timeout}
            min={1}
            max={120_000}
            onChange={(v) => update(id, 'timeout', v)}
          />
          {TRANSPORTS.map((t) => (
            <OptionToggle
              key={t}
              label={TRANSPORT_LABELS[t]}
              checked={connection.transports.includes(t)}
              onChange={(on) => toggleTransport(t, on)}
              disabled={live}
            />
          ))}
        </div>

        <div className="space-y-2">
          <OptionToggle
            label="Auto-reconnect"
            checked={connection.autoReconnect}
            onChange={(v) => update(id, 'autoReconnect', v)}
            disabled={live}
          />
          {connection.autoReconnect && (
            <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
              <NumberField
                label="Attempts"
                value={connection.reconnectionAttempts}
                min={0}
                max={100}
                onChange={(v) => update(id, 'reconnectionAttempts', v)}
              />
              <NumberField
                label="Delay (ms)"
                value={connection.reconnectionDelay}
                min={0}
                max={60_000}
                onChange={(v) => update(id, 'reconnectionDelay', v)}
              />
              <NumberField
                label="Max delay (ms)"
                value={connection.reconnectionDelayMax}
                min={0}
                max={300_000}
                onChange={(v) => update(id, 'reconnectionDelayMax', v)}
              />
              <NumberField
                label="Randomization"
                value={connection.randomizationFactor}
                min={0}
                max={1}
                step={0.1}
                onChange={(v) => update(id, 'randomizationFactor', v)}
              />
            </div>
          )}
        </div>
      </fieldset>
    </OptionsPane>
  );
}
