import type { ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { useNumberDraft } from '@/hooks/useNumberDraft';

type DraftNumberInputProps = Omit<
  ComponentProps<typeof Input>,
  'value' | 'onChange' | 'onBlur' | 'type'
> & {
  value: number;
  /** The number to save for a typed one, or undefined to keep waiting. */
  toSaved: (typed: number) => number | undefined;
  onValueChange: (value: number) => void;
};

/** Number field that can be emptied and retyped (see `useNumberDraft`). */
export function DraftNumberInput({
  value,
  toSaved,
  onValueChange,
  ...props
}: DraftNumberInputProps) {
  return <Input {...props} type="number" {...useNumberDraft(value, onValueChange, toSaved)} />;
}
