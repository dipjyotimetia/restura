import { type ComponentProps, useState } from 'react';
import { Input } from '@/components/ui/input';

type DraftNumberInputProps = Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'> & {
  value: number;
  /** The number to save for a typed one, or undefined to keep waiting. */
  toSaved: (typed: number) => number | undefined;
  onValueChange: (value: number) => void;
};

/**
 * Number field that keeps what is being typed. Replacing an unusable value at
 * once (an empty field or the "0" of "0.5" became 1) made some numbers
 * impossible to type; here the last good value returns on blur instead.
 */
export function DraftNumberInput({
  value,
  toSaved,
  onValueChange,
  ...props
}: DraftNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      {...props}
      type="number"
      value={draft ?? value}
      onChange={(event) => {
        // Typing after the "0" of an unset field means a new number, not "0250".
        const text = event.target.value.replace(/^0+(?=\d)/, '');
        setDraft(text);
        const saved = text === '' ? undefined : toSaved(Number(text));
        if (saved !== undefined) onValueChange(saved);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
