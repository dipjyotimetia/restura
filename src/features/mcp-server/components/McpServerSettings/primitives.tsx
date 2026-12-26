import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/** Settings primitives are passed in so this feature does not import the settings feature. */
export interface SettingsPrimitives {
  Group: (props: { label?: string; help?: ReactNode; children: ReactNode }) => ReactNode;
  Row: (props: {
    label: string;
    help?: ReactNode;
    /** A warning, an error or a choice that belongs to the row; always in view. */
    note?: ReactNode;
    control: ReactNode;
  }) => ReactNode;
}

export function CopyBlock({
  copyLabel,
  text,
  file,
  testId,
}: {
  /** The button's words, e.g. "Copy command". */
  copyLabel: string;
  text: string;
  /** Where the text goes, when it is a config file. */
  file?: string;
  testId?: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-sp-12 text-sp-muted">{file}</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(text);
            toast.success('Copied');
          }}
        >
          {copyLabel}
        </Button>
      </div>
      <pre
        data-testid={testId}
        className="overflow-x-auto rounded-sp-btn bg-sp-surface-lo p-3 font-mono text-sp-11 text-sp-text whitespace-pre"
      >
        {text}
      </pre>
    </div>
  );
}

export function LevelSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger className="h-7 w-[132px] text-xs" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} className="text-xs">
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
