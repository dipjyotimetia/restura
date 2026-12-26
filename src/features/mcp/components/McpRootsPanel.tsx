import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/spatial';
import { isValidRootUri } from '@/features/mcp/lib/mcpClientRequests';
import type { McpRoot } from '@/types';

interface McpRootsPanelProps {
  roots: McpRoot[];
  /** Commit the edited list (persist + push to main, which notifies the live session). */
  onSave: (roots: McpRoot[]) => Promise<{ ok: true } | { ok: false; error: string }>;
}

const MAX_ROOTS = 100;

/**
 * Per-connection client roots (#860, desktop-only): the directories answered to
 * the server's `roots/list`. Edits are drafted locally
 * and committed with Save so one edit sends one
 * `notifications/roots/list_changed`, not one per keystroke.
 */
export function McpRootsPanel({ roots, onSave }: McpRootsPanelProps) {
  const [draft, setDraft] = useState<McpRoot[]>(roots);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => setDraft(roots), [roots]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(roots);
  const invalid = draft.findIndex((root) => !isValidRootUri(root.uri));

  const update = (index: number, patch: Partial<McpRoot>) =>
    setDraft((current) =>
      current.map((root, i) => {
        if (i !== index) return root;
        const next = { ...root, ...patch };
        if (!next.name) delete next.name;
        return next;
      })
    );

  const save = async () => {
    if (invalid !== -1) {
      setError('Every root must be a file:// URI on this computer.');
      return;
    }
    setSaving(true);
    const result = await onSave(draft);
    setSaving(false);
    setError(result.ok ? null : result.error);
  };

  return (
    <div className="space-y-2">
      <p className="sp-label">Folders the server may use</p>
      {draft.map((root, index) => (
        <div key={index} className="flex items-center gap-2">
          <TextField
            mono
            size="sm"
            aria-label={`Root ${index + 1} URI`}
            aria-invalid={!isValidRootUri(root.uri)}
            placeholder="file:///path/to/project"
            value={root.uri}
            onChange={(event) => update(index, { uri: event.target.value })}
            className="flex-[2] min-w-0"
          />
          <TextField
            size="sm"
            aria-label={`Root ${index + 1} name`}
            placeholder="Name (optional)"
            value={root.name ?? ''}
            onChange={(event) => update(index, { name: event.target.value })}
            className="flex-1 min-w-0"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove root ${index + 1}`}
            onClick={() => setDraft((current) => current.filter((_, i) => i !== index))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      {error && (
        <p className="text-sp-12 text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={draft.length >= MAX_ROOTS}
          onClick={() => setDraft((current) => [...current, { uri: '' }])}
        >
          <Plus />
          Add root
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!dirty || saving}
          onClick={() => void save()}
        >
          Save roots
        </Button>
      </div>
    </div>
  );
}
