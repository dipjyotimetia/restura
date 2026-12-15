import { DesktopAppDownloadLink } from '@/components/shared/messageLog/MessageLogControls';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Floater } from '@/components/ui/spatial';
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
      className="inline-flex items-center justify-center h-5 px-1.5 font-mono font-bold text-sp-9 rounded-sp-chip"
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
            {qos}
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
