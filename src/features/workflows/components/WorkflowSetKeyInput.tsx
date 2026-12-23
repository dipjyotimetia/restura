import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { renameSetKey } from '../lib/workflowBlocks';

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
  const [edit, setEdit] = useState<{ key: string; text: string } | null>(null);
  const stored = edit?.key ?? Object.keys(set)[0] ?? 'value';
  const invalid = edit !== null && renameSetKey(set, stored, edit.text) === undefined;
  return (
    <Input
      id={id}
      className="mt-1 font-mono text-xs"
      value={edit?.text ?? stored}
      aria-invalid={invalid}
      onChange={(event) => {
        const text = event.target.value;
        const next = renameSetKey(set, stored, text);
        setEdit({ key: next ? text.trim() : stored, text });
        if (next) onRename(next);
      }}
      onBlur={() => setEdit(null)}
    />
  );
}
