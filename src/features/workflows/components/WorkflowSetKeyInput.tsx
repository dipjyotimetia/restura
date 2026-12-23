import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { renameFirstSetKey } from '../lib/workflowBlocks';

interface WorkflowSetKeyInputProps {
  id: string;
  set: Record<string, unknown>;
  onRename: (set: Record<string, unknown>) => void;
}

/**
 * Renames the first key of a "Set value" block. Text that cannot be a key yet
 * (blank, or a name another key holds) stays in the field without touching the
 * block, and the field falls back to the stored key on blur.
 */
export function WorkflowSetKeyInput({ id, set, onRename }: WorkflowSetKeyInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const stored = Object.keys(set)[0] ?? 'value';
  const invalid = draft !== null && renameFirstSetKey(set, draft) === undefined;
  return (
    <Input
      id={id}
      className="mt-1 font-mono text-xs"
      value={draft ?? stored}
      aria-invalid={invalid}
      onChange={(event) => {
        setDraft(event.target.value);
        const next = renameFirstSetKey(set, event.target.value);
        if (next) onRename(next);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
