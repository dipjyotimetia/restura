import { Check, Circle } from 'lucide-react';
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
  if (steps.every((step) => step.done)) return null;
  return (
    <section aria-label="Getting started" className="mt-6">
      <h2 className="px-2.5 text-sp-11 font-medium text-sp-muted">Getting started</h2>
      <ol className="mt-1">
        {steps.map((step) => (
          <li key={step.label}>
            <button
              type="button"
              onClick={() => onOpen(step.tab)}
              className="flex w-full items-center gap-2.5 rounded-sp-btn px-2.5 py-1.5 text-left text-sp-12 text-sp-muted hover:bg-sp-hover hover:text-sp-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
            >
              {step.done ? (
                <Check className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <Circle className="size-3.5 shrink-0" aria-hidden />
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
