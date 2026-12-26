import { type ReactNode, useId } from 'react';
import { OptionField } from '@/components/shared/StreamSplit';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { MqttQoS } from '@/features/mqtt/store/useMqttStore';

export const FIELD_CLASS = 'h-8 text-xs font-mono';

const QOS_LABELS: ReadonlyArray<{ value: MqttQoS; label: string }> = [
  { value: 0, label: '0 (at most once)' },
  { value: 1, label: '1 (at least once)' },
  { value: 2, label: '2 (exactly once)' },
];

export function QosField({
  value,
  onChange,
  id,
  className,
}: {
  value: MqttQoS;
  onChange: (qos: MqttQoS) => void;
  id: string;
  className?: string;
}) {
  return (
    <OptionField label="QoS" htmlFor={id} {...(className ? { className } : {})}>
      <Select value={String(value)} onValueChange={(next) => onChange(Number(next) as MqttQoS)}>
        <SelectTrigger id={id} className="h-8 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {QOS_LABELS.map((qos) => (
            <SelectItem key={qos.value} value={String(qos.value)}>
              {qos.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </OptionField>
  );
}

function optionalNumber(value: string): number | undefined {
  return value.trim() === '' || Number.isNaN(Number(value)) ? undefined : Number(value);
}

/** An optional number: empty means "not sent". */
export function NumberField({
  label,
  value,
  onChange,
  min = 0,
  help,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  min?: number;
  help?: ReactNode;
}) {
  const id = useId();
  return (
    <OptionField label={label} htmlFor={id} help={help}>
      <Input
        id={id}
        type="number"
        min={min}
        value={value ?? ''}
        onChange={(event) => onChange(optionalNumber(event.target.value))}
        className={FIELD_CLASS}
      />
    </OptionField>
  );
}

/** An optional text: empty means "not sent". */
export function TextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <OptionField label={label} htmlFor={id}>
      <Input
        id={id}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
        placeholder={placeholder}
        className={FIELD_CLASS}
      />
    </OptionField>
  );
}
