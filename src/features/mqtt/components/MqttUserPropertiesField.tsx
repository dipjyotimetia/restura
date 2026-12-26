import { useId, useState } from 'react';
import { OptionField } from '@/components/shared/StreamSplit';
import { Textarea } from '@/components/ui/textarea';

/** `key=value` lines ⇄ MQTT 5 user properties. */
export function parseUserProperties(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function formatUserProperties(props: Record<string, string> | undefined): string {
  return props
    ? Object.entries(props)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')
    : '';
}

/** Shows the lines as typed while editing; half-typed ones are not saved. */
export function UserPropertiesField({
  value,
  onChange,
}: {
  value: Record<string, string> | undefined;
  onChange: (value: Record<string, string> | undefined) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <OptionField label="User properties (key=value per line)" htmlFor={id}>
      <Textarea
        id={id}
        value={draft ?? formatUserProperties(value)}
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(parseUserProperties(event.target.value));
        }}
        onBlur={() => setDraft(null)}
        className="font-mono text-xs"
        rows={2}
      />
    </OptionField>
  );
}
