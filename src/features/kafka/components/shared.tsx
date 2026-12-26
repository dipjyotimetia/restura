import { X } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import { OptionField } from '@/components/shared/StreamSplit';
import { Input } from '@/components/ui/input';
import type { KafkaConnection, KafkaSchemaRef } from '../store/useKafkaStore';

export const FIELD_CLASS = 'h-8 text-xs font-mono';

/** Placeholder of an empty password field once its secret is in the keychain. */
export const STORED_SECRET = 'Stored. Leave blank to keep it.';

/** "Schema 12 (orders-value v3)" beside a field that the registry decoded. */
export function schemaLabel(ref: KafkaSchemaRef | undefined): string | undefined {
  if (!ref) return undefined;
  if (!ref.subject) return `Schema ${ref.id}`;
  const version = ref.version !== undefined ? ` v${ref.version}` : '';
  return `Schema ${ref.id} (${ref.subject}${version})`;
}

/** How much is set beyond plain brokers, for the Options button. */
export function kafkaOptionsCount({ auth, registry }: KafkaConnection): number {
  return [auth.securityProtocol !== 'PLAINTEXT', registry].filter(Boolean).length;
}

/** DOM id of the connection form's broker field, so the target bar can focus it. */
export const KAFKA_BROKER_FIELD_ID = 'kafka-broker-draft';

/** One labelled text input. Other props go to the input. */
export function LabeledInput({
  label,
  help,
  fieldClassName,
  onValueChange,
  id,
  ...input
}: {
  label: string;
  help?: ReactNode;
  fieldClassName?: string;
  onValueChange: (value: string) => void;
} & Omit<ComponentProps<typeof Input>, 'onChange'>) {
  const ownId = useId();
  const fieldId = id ?? ownId;
  return (
    <OptionField
      label={label}
      htmlFor={fieldId}
      help={help}
      {...(fieldClassName ? { className: fieldClassName } : {})}
    >
      <Input
        id={fieldId}
        className={FIELD_CLASS}
        {...input}
        onChange={(event) => onValueChange(event.target.value)}
      />
    </OptionField>
  );
}

/** Names already added (topics, brokers), each with its remove button. */
export function ChipList({
  items,
  removeLabel,
  onRemove,
}: {
  items: readonly string[];
  removeLabel: (item: string) => string;
  onRemove: (index: number) => void;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 pb-1">
      {items.map((item, index) => (
        <li
          key={`${item}-${index}`}
          className="inline-flex h-7 min-w-0 items-center gap-1 rounded-sp-chip bg-sp-surface-lo pl-2 font-mono text-sp-12 text-sp-text"
        >
          <span className="truncate">{item}</span>
          <button
            type="button"
            onClick={() => onRemove(index)}
            aria-label={removeLabel(item)}
            title="Remove"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-sp-chip text-sp-dim hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
