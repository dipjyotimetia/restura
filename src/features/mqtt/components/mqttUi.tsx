import { DesktopAppDownloadLink } from '@/components/shared/messageLog/MessageLogControls';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Floater } from '@/components/ui/spatial';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { MqttQoS } from '@/features/mqtt/store/useMqttStore';

export const MQTT_GREEN = 'var(--color-proto-mqtt)';

const QOS_VALUES: MqttQoS[] = [0, 1, 2];

export function QosPill({ qos }: { qos: MqttQoS }) {
  const colors = [
    'var(--color-neutral)',
    'var(--color-method-put)',
    'var(--color-method-patch)',
  ] as const;
  const color = colors[qos];
  return (
    <span
      className="inline-flex items-center justify-center h-5 px-1.5 font-mono font-bold text-sp-10 rounded-sp-chip"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 15%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
      }}
    >
      Q{qos}
    </span>
  );
}

/** Compact 0/1/2 QoS picker. The publish view uses its own labelled variant. */
export function QosSelect({
  value,
  onChange,
  triggerClassName = 'h-8 text-xs',
  id,
}: {
  value: MqttQoS;
  onChange: (qos: MqttQoS) => void;
  triggerClassName?: string;
  /** Lets a <Label htmlFor> name the trigger. */
  id?: string;
}) {
  return (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next) as MqttQoS)}>
      <SelectTrigger id={id} className={triggerClassName}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {QOS_VALUES.map((qos) => (
          <SelectItem key={qos} value={String(qos)}>
            {String(qos)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function DesktopOnlyPanel() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <Floater radius="panel" className="max-w-md p-6 text-center space-y-3">
        <h2 className="text-lg font-semibold text-sp-text">MQTT is a desktop-only feature</h2>
        <p className="text-sm text-sp-muted">
          The MQTT client opens raw TCP/TLS sockets to your broker, which the browser cannot do.
          Download the Restura desktop app to publish and subscribe over MQTT.
        </p>
        <DesktopAppDownloadLink />
      </Floater>
    </div>
  );
}

/** Raised card for a fieldset; the legend floats so it sits inside the border, not on it. */
export const FIELDSET_CARD =
  'space-y-2 rounded-sp-card border border-sp-line bg-sp-surface p-3 [&>legend+*]:clear-both';
export const FIELDSET_LEGEND = 'sp-label float-left mb-2 w-full text-xs';

export function MqttTabStrip({
  messages,
  subscriptions,
}: Record<'messages' | 'subscriptions', number>) {
  return (
    <Floater radius="pill" className="w-fit max-w-full shrink-0 p-0.5">
      <TabsList className="bg-transparent">
        <TabsTrigger value="messages">Messages ({messages})</TabsTrigger>
        <TabsTrigger value="publish">Publish</TabsTrigger>
        <TabsTrigger value="subscribe">Subscribe ({subscriptions})</TabsTrigger>
        <TabsTrigger value="connection">Connection</TabsTrigger>
      </TabsList>
    </Floater>
  );
}
