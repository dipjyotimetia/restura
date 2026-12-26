import type { ReactNode } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/shared/utils';

export interface OptionSelectOption<T extends string> {
  value: T;
  label: ReactNode;
}

/**
 * A `Select` primitive driven by an options list, for the Kafka forms that
 * used native `<select>` elements. `id` lets a `<Label htmlFor>` name it.
 */
export function OptionSelect<T extends string>({
  id,
  value,
  onValueChange,
  options,
  ariaLabel,
  className,
  disabled = false,
}: {
  id?: string;
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<OptionSelectOption<T>>;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(next) => onValueChange(next as T)} disabled={disabled}>
      <SelectTrigger id={id} aria-label={ariaLabel} className={cn('h-8 w-full text-xs', className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
