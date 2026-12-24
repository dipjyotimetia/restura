import { Plus, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TextField } from '@/components/ui/spatial';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';
import { runtimeVariablesKey, useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import type { ResponseVariable, ResponseVariableScope } from '@/types';

const SCOPE_OPTIONS: ReadonlyArray<{ value: ResponseVariableScope; label: string }> = [
  { value: 'runtime', label: 'This session' },
  { value: 'environment', label: 'Active environment' },
  { value: 'collection', label: 'Collection' },
  { value: 'request', label: 'Test script only' },
];

const EXAMPLES = ['res.body.token', "res('items[0].id')", "res.headers['x-request-id']"];

interface ResponseVariablesEditorProps {
  rows: ResponseVariable[];
  onChange: (rows: ResponseVariable[]) => void;
}

/** Why a row will not be saved where it says, in one line; undefined when it will. */
function useScopeNotice(rows: ResponseVariable[]): string | undefined {
  const savedRequestId = useRequestStore((s) => tabScopeItemId(s.getActiveTab()));
  const collectionId = useCollectionStore((s) =>
    savedRequestId ? s.getCollectionByItemId(savedRequestId)?.id : undefined
  );
  const hasEnvironment = useEnvironmentStore((s) => {
    const active = s.environments.find((e) => e.id === s.activeEnvironmentId);
    return Boolean(active && (!active.collectionId || active.collectionId === collectionId));
  });
  const uses = (scope: ResponseVariableScope) => rows.some((r) => r.enabled && r.scope === scope);
  if (uses('environment') && !hasEnvironment) {
    return 'No environment is active for this request, so “Active environment” values are not saved. Choose one first.';
  }
  if (uses('collection') && !collectionId) {
    return 'This request is not in a collection, so “Collection” values are not saved. Save it first.';
  }
  return undefined;
}

/** Session values this request can read, with a way to forget them. */
function SessionValues() {
  const savedRequestId = useRequestStore((s) => tabScopeItemId(s.getActiveTab()));
  const collectionId = useCollectionStore((s) =>
    savedRequestId ? s.getCollectionByItemId(savedRequestId)?.id : undefined
  );
  const environmentId = useEnvironmentStore((s) => s.activeEnvironmentId);
  const key = runtimeVariablesKey(collectionId, environmentId);
  const names = useRuntimeVariablesStore((s) => s.byScope[key]);
  const clear = useRuntimeVariablesStore((s) => s.clear);
  if (!names || Object.keys(names).length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sp-12 text-sp-muted">
      <span className="min-w-0 break-words">
        Set this session: <span className="font-mono">{Object.keys(names).join(', ')}</span>
      </span>
      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => clear(key)}>
        Forget values
      </Button>
    </div>
  );
}

/** Rows that set a variable from the response with an expression, no script needed. */
export function ResponseVariablesEditor({ rows, onChange }: ResponseVariablesEditorProps) {
  const hintId = useId();
  const notice = useScopeNotice(rows);
  const update = (id: string, patch: Partial<ResponseVariable>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const add = () =>
    onChange([
      ...rows,
      { id: uuidv4(), name: '', expression: '', scope: 'runtime', enabled: true },
    ]);

  return (
    <div className="flex flex-col gap-3">
      <p id={hintId} className="text-sp-12 text-sp-muted">
        Set variables from the response, before the test script runs. Try{' '}
        {EXAMPLES.map((example, i) => (
          <span key={example}>
            {i > 0 && ', '}
            <code className="font-mono text-sp-text">{example}</code>
          </span>
        ))}
        .
      </p>
      {rows.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Response variables">
          {rows.map((row, i) => {
            const label = row.name.trim() || `variable ${i + 1}`;
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-2">
                <Checkbox
                  checked={row.enabled}
                  onCheckedChange={(checked) => update(row.id, { enabled: checked === true })}
                  aria-label={`Enable ${label}`}
                />
                <TextField
                  mono
                  className="min-w-[120px] flex-1"
                  value={row.name}
                  placeholder="token"
                  aria-label={`Name of ${label}`}
                  onChange={(e) => update(row.id, { name: e.target.value })}
                />
                <TextField
                  mono
                  className="min-w-[180px] flex-[2]"
                  value={row.expression}
                  placeholder="res.body.token"
                  spellCheck={false}
                  aria-label={`Expression for ${label}`}
                  aria-describedby={hintId}
                  onChange={(e) => update(row.id, { expression: e.target.value })}
                />
                <Select
                  value={row.scope}
                  onValueChange={(scope) =>
                    update(row.id, { scope: scope as ResponseVariableScope })
                  }
                >
                  <SelectTrigger
                    className="h-8 w-[170px] text-sp-12"
                    aria-label={`Where to keep ${label}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCOPE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-8 p-0"
                  aria-label={`Remove ${label}`}
                  onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                >
                  <Trash2 size={14} />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {notice && (
        <p role="status" className="text-sp-12 text-warning">
          {notice}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" className="h-7 text-xs" onClick={add}>
          <Plus className="mr-1.5 h-3 w-3" />
          Add variable
        </Button>
        <SessionValues />
      </div>
    </div>
  );
}
