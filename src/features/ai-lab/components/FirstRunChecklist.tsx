import { Check, Circle } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import type { AiLabTab } from '../store/useAiLabUiStore';

export interface FirstRunStep {
  label: string;
  done: boolean;
  tab: AiLabTab;
}

/**
 * Getting-started steps for a new AI Lab user. Nothing works until a model is
 * added, and Models is last in the nav, so the first open step points there.
 * Hidden once every step is done.
 */
export function FirstRunChecklist({
  steps,
  onOpen,
}: {
  steps: readonly FirstRunStep[];
  onOpen: (tab: AiLabTab) => void;
}) {
  const remaining = steps.filter((step) => !step.done).length;
  if (remaining === 0) return null;
  return (
    <section aria-label="Getting started" className="mt-3 border-t border-sp-line px-2 pt-2">
      <div className="text-sp-11 font-semibold text-sp-dim">
        Getting started · {steps.length - remaining}/{steps.length}
      </div>
      <ol className="mt-1 space-y-0.5">
        {steps.map((step) => (
          <li key={step.label}>
            <button
              type="button"
              onClick={() => onOpen(step.tab)}
              className={cn(
                'flex w-full items-center gap-1.5 rounded-sp-chip px-1 py-0.5 text-left text-sp-11 hover:bg-sp-hover',
                step.done ? 'text-sp-dim line-through' : 'text-sp-text'
              )}
            >
              {step.done ? (
                <Check className="h-3 w-3 shrink-0 text-success" aria-hidden />
              ) : (
                <Circle className="h-3 w-3 shrink-0 text-sp-dim" aria-hidden />
              )}
              <span>{step.label}</span>
              <span className="sr-only">{step.done ? '(done)' : '(to do)'}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
