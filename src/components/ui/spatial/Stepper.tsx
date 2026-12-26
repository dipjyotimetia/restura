import { ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/shared/utils';

export interface StepperProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  className?: string;
  ariaLabel?: string;
}

/** A number field with step buttons. One width, with or without a unit, so a column of them lines up. */
export function Stepper({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  unit,
  className,
  ariaLabel,
}: StepperProps) {
  // What is being typed, until blur or Enter. Clamping each keystroke would turn
  // the "5" of "50" into the minimum and leave the user typing after it.
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const inc = () => onChange(clamp(value + step));
  const dec = () => onChange(clamp(value - step));
  const edit = (text: string) => {
    setDraft(text);
    // A number that already fits applies at once, so closing the panel keeps it.
    const next = Number(text);
    if (text !== '' && next === clamp(next)) onChange(next);
  };
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const next = Number(draft);
    if (draft !== '' && !Number.isNaN(next)) onChange(clamp(next));
  };
  return (
    <div
      className={cn(
        'inline-flex w-28 items-center h-7 rounded-sp-btn bg-sp-field border border-sp-line focus-within:border-sp-accent/60 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-sp-accent',
        className
      )}
      aria-label={ariaLabel}
    >
      <input
        type="number"
        aria-label={ariaLabel ?? 'Value'}
        value={draft ?? value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => edit(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
        className="min-w-0 flex-1 h-full bg-transparent text-sp-text font-mono text-sp-12 text-right px-2 outline-transparent! tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
      />
      {unit && <span className="text-sp-dim text-sp-11 font-mono pr-2">{unit}</span>}
      <div className="flex flex-col h-full border-l border-sp-line">
        <button
          type="button"
          onClick={inc}
          className="flex-1 px-1.5 hover:bg-sp-hover text-sp-muted hover:text-sp-text outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
          aria-label={ariaLabel ? `Increase ${ariaLabel}` : 'Increase'}
        >
          <ChevronUp size={10} />
        </button>
        <button
          type="button"
          onClick={dec}
          className="flex-1 px-1.5 hover:bg-sp-hover text-sp-muted hover:text-sp-text border-t border-sp-line outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
          aria-label={ariaLabel ? `Decrease ${ariaLabel}` : 'Decrease'}
        >
          <ChevronDown size={10} />
        </button>
      </div>
    </div>
  );
}
