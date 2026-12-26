import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Floater, Segmented } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { downloadBlob } from '@/lib/shared/file-utils';
import { cn } from '@/lib/shared/utils';
import {
  draftFromDataset,
  type EditableCase,
  type EditMode,
  normalizeCase,
  parseCases,
  serializeCases,
} from '../lib/datasetDraft';
import { casesFromCsv, casesFromJsonl, casesToCsv, casesToJsonl } from '../lib/datasetIo';
import { toggleSetKey } from '../lib/modelOptions';
import { plural } from '../lib/plural';
import { useAiLabStore } from '../store/useAiLabStore';
import { useAiLabUiStore } from '../store/useAiLabUiStore';
import type { DatasetCase } from '../types';
import { DatasetCaseRow } from './DatasetCaseRow';
import { EmptyState } from './EmptyState';
import { FieldLabel } from './FieldLabel';
import { ImportFromHistoryDialog } from './ImportFromHistoryDialog';
import { OpenApiGenDialog } from './OpenApiGenDialog';
import { RedteamGenDialog } from './RedteamGenDialog';
import { ShowMore, useShowMore } from './ShowMore';

// JSON-mode reparse debounce — a keystroke updates the textarea immediately,
// but re-parsing + resyncing the canonical `cases` array is deferred so a
// large pasted array doesn't re-run JSON.parse on every character.
const JSON_REPARSE_DEBOUNCE_MS = 300;

// Above this many cases the structured view starts rows collapsed — rendering
// hundreds of full editing cards at once made big imports unusable.
const COLLAPSE_THRESHOLD = 20;

const defaultExpandedKeys = (cases: EditableCase[]): Set<string> =>
  cases.length > COLLAPSE_THRESHOLD ? new Set() : new Set(cases.map((c) => c._key));

/**
 * Cases are edited either as structured rows (vars/expected/reference) or as a
 * raw JSON array of { vars, expected?, reference?, turns?, split? } — the JSON view is
 * the escape hatch for multi-turn / advanced shapes. The draft's `cases` array
 * is the single source of truth (so structured edits don't re-serialise the
 * whole dataset on every keystroke); the JSON tab edits `jsonText` and syncs
 * back into `cases` whenever it parses.
 *
 * The whole work buffer lives in useAiLabUiStore (see lib/datasetDraft), like
 * every other tab draft, so neither sub-tab switches nor in-tab dataset
 * switches can silently discard edits — the latter additionally gate on a
 * discard confirm while dirty.
 */
export function DatasetEditor() {
  const datasets = useAiLabStore((s) => s.datasets);
  const upsertDataset = useAiLabStore((s) => s.upsertDataset);
  const removeDataset = useAiLabStore((s) => s.removeDataset);

  const activeId = useAiLabUiStore((s) => s.datasetId);
  const setActiveId = useAiLabUiStore((s) => s.setDatasetId);
  const draft = useAiLabUiStore((s) => s.datasetDraft);
  const setDraft = useAiLabUiStore((s) => s.setDatasetDraft);
  const patchDraft = useAiLabUiStore((s) => s.patchDatasetDraft);
  const updateCases = useAiLabUiStore((s) => s.updateDatasetDraftCases);

  // View-local: fine to reset on unmount, unlike the edit buffer.
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [source, setSource] = useState<'openapi' | 'history' | 'redteam' | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const reparseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Snapshot of jsonText as seeded on entering JSON mode; if it's unchanged on
  // exit we keep the existing cases (a reparse would mint fresh `_key`s and
  // needlessly reassign case ids on save).
  const jsonSeedRef = useRef<string | null>(null);

  useEffect(() => () => clearTimeout(reparseTimer.current), []);

  const active = activeId ? datasets[activeId] : undefined;
  const dirty = draft?.dirty ?? false;
  const mode = draft?.mode ?? 'structured';
  const cases = draft?.cases ?? [];

  const { confirm: confirmDelete, DialogComponent: DeleteDatasetDialog } = useConfirmDialog({
    title: 'Delete dataset?',
    description: active
      ? `"${active.name}" and its ${plural(active.cases.length, 'case')} cannot be restored.`
      : '',
    confirmText: 'Delete dataset',
    variant: 'destructive',
  });
  const { confirm: confirmDiscard, DialogComponent: DiscardChangesDialog } = useConfirmDialog({
    title: 'Discard unsaved changes?',
    description: `Your edits to "${draft?.name || 'this dataset'}" are not saved.`,
    confirmText: 'Discard changes',
    variant: 'destructive',
  });

  const { confirm: confirmReplace, DialogComponent: ReplaceCasesDialog } = useConfirmDialog({
    title: 'Replace all cases?',
    description: `The file replaces the ${plural(cases.length, 'case')} in "${draft?.name || 'this dataset'}". They cannot be restored.`,
    confirmText: 'Replace cases',
    variant: 'destructive',
  });

  // (Re)build the work buffer when the selection points at a dataset the
  // current draft doesn't cover. A save updates the store dataset object but
  // keeps datasetId === activeId, so in-progress edits are never clobbered.
  useEffect(() => {
    if (!active || draft?.datasetId === active.id) return;
    clearTimeout(reparseTimer.current);
    const next = draftFromDataset(active, draft?.mode ?? 'structured');
    setDraft(next);
    setJsonError(null);
    jsonSeedRef.current = next.mode === 'json' ? next.jsonText : null;
    setExpandedKeys(defaultExpandedKeys(next.cases));
  }, [active, draft?.datasetId, draft?.mode, setDraft]);

  /** Route every selection change through the dirty guard. */
  const switchTo = useCallback(
    async (id: string | null) => {
      if (id === useAiLabUiStore.getState().datasetId) return;
      if (useAiLabUiStore.getState().datasetDraft?.dirty && !(await confirmDiscard())) return;
      setActiveId(id);
    },
    [confirmDiscard, setActiveId]
  );

  const caseList = useShowMore(cases, 50, activeId ?? '');

  // Case mutations go through the store's functional updater (marks dirty);
  // all stable so the memoized CaseRow only re-renders the row that changed.
  const updateCase = useCallback(
    (key: string, patch: Partial<EditableCase>) =>
      updateCases((prev) => prev.map((c) => (c._key === key ? { ...c, ...patch } : c))),
    [updateCases]
  );
  const removeCase = useCallback(
    (key: string) => updateCases((prev) => prev.filter((c) => c._key !== key)),
    [updateCases]
  );
  const addCase = () => {
    const c: EditableCase = { _key: crypto.randomUUID(), vars: {} };
    updateCases((prev) => [...prev, c]);
    caseList.showAll();
    setExpandedKeys((prev) => new Set(prev).add(c._key));
  };
  const toggleExpanded = useCallback(
    (key: string) => setExpandedKeys((prev) => toggleSetKey(prev, key)),
    []
  );

  // JSON tab edits: validate on the fly and mirror into the canonical array so
  // a Save (or a switch back to structured) always uses the latest valid text.
  // The reparse is debounced; flushJsonReparse forces it for callers (Save, tab
  // switch) that need cases/jsonError to match the textarea right now.
  const flushJsonReparse = (text: string) => {
    clearTimeout(reparseTimer.current);
    const res = parseCases(text);
    if (res.ok) {
      updateCases(() => res.cases);
      setJsonError(null);
    } else {
      setJsonError(res.error);
    }
    return res;
  };

  const onJsonChange = (text: string) => {
    patchDraft({ jsonText: text, dirty: true });
    clearTimeout(reparseTimer.current);
    reparseTimer.current = setTimeout(() => flushJsonReparse(text), JSON_REPARSE_DEBOUNCE_MS);
  };

  const setMode = (next: EditMode) => {
    if (!draft || next === draft.mode) return;
    if (next === 'json') {
      // Seed the textarea from the canonical array (this is the only place
      // structured edits get serialised).
      const seeded = serializeCases(draft.cases);
      jsonSeedRef.current = seeded;
      patchDraft({ mode: 'json', jsonText: seeded });
      setJsonError(null);
      return;
    }
    // Untouched JSON → keep the existing cases (and their identities).
    if (draft.jsonText === jsonSeedRef.current) {
      patchDraft({ mode: 'structured' });
      return;
    }
    const res = flushJsonReparse(draft.jsonText);
    if (!res.ok) {
      // Don't silently drop invalid JSON when leaving the JSON tab.
      toast.error(`Invalid JSON: ${res.error}`);
      return;
    }
    patchDraft({ mode: 'structured' });
    setExpandedKeys(defaultExpandedKeys(res.cases));
  };

  const createNew = async () => {
    if (dirty && !(await confirmDiscard())) return;
    const id = upsertDataset({ name: 'New dataset', cases: [] });
    setActiveId(id);
  };

  const save = () => {
    if (!draft || !activeId) return;
    // In JSON mode, force the pending debounced reparse so `cases` reflects
    // whatever is currently in the textarea, not a stale pre-debounce value.
    let sourceCases = draft.cases;
    if (draft.mode === 'json' && draft.jsonText !== jsonSeedRef.current) {
      const res = flushJsonReparse(draft.jsonText);
      if (!res.ok) {
        toast.error(`Invalid JSON: ${res.error}`);
        return;
      }
      sourceCases = res.cases;
    }
    // `_key` is seeded from the persisted case id on load, so ids survive
    // removals/reorders.
    const out: DatasetCase[] = sourceCases.map((c) => ({
      id: c._key,
      vars: c.vars ?? {},
      ...(c.expected !== undefined ? { expected: c.expected } : {}),
      ...(c.reference !== undefined ? { reference: c.reference } : {}),
      ...(c.turns !== undefined ? { turns: c.turns } : {}),
      ...(c.split !== undefined ? { split: c.split } : {}),
    }));
    upsertDataset({ id: activeId, name: draft.name.trim() || 'Untitled', cases: out });
    patchDraft({ dirty: false });
    toast.success('Dataset saved');
  };

  const handleDeleteClick = async () => {
    if (!active) return;
    if (!(await confirmDelete())) return;
    removeDataset(active.id);
    setActiveId(null);
    setDraft(null);
  };

  /** Export the active dataset's cases (sans ids) as CSV or JSONL. */
  const exportCases = (format: 'jsonl' | 'csv') => {
    if (!active) return;
    const exportable = active.cases.map(({ id: _id, ...rest }) => rest);
    const safeName = active.name.replace(/[^a-z0-9-_]+/gi, '_') || 'dataset';
    if (format === 'jsonl') {
      downloadBlob(casesToJsonl(exportable), `${safeName}.jsonl`, 'application/x-ndjson');
    } else {
      downloadBlob(casesToCsv(exportable), `${safeName}.csv`, 'text/csv');
    }
  };

  /** Import cases from a picked .jsonl/.csv file into the active dataset. */
  const onImportFile = async (file: File) => {
    if (!draft || !activeId) return;
    const text = await file.text();
    try {
      const incoming = file.name.toLowerCase().endsWith('.csv')
        ? casesFromCsv(text)
        : casesFromJsonl(text);
      if (incoming.length === 0) {
        toast.error('No cases found in file.');
        return;
      }
      if (cases.length > 0 && !(await confirmReplace())) return;
      const imported: DatasetCase[] = incoming.map((c) => ({ id: crypto.randomUUID(), ...c }));
      const name = draft.name.trim() || active?.name || 'Untitled';
      upsertDataset({ id: activeId, name, cases: imported });
      const nextCases = incoming.map(normalizeCase);
      const jsonText = draft.mode === 'json' ? serializeCases(nextCases) : '[]';
      jsonSeedRef.current = draft.mode === 'json' ? jsonText : null;
      setDraft({ ...draft, name, cases: nextCases, jsonText, dirty: false });
      setJsonError(null);
      setExpandedKeys(defaultExpandedKeys(nextCases));
      toast.success(`Imported ${plural(imported.length, 'case')}`);
    } catch (e) {
      toast.error(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const datasetList = useShowMore(
    useMemo(() => Object.values(datasets), [datasets]),
    30
  );
  // switchTo, not setActiveId: the dirty guard covers new datasets too.
  const sourceProps = (kind: NonNullable<typeof source>) => ({
    open: source === kind,
    onOpenChange: (open: boolean) => setSource(open ? kind : null),
    onCreated: (id: string) => void switchTo(id),
  });

  return (
    <>
      <ResizableLayout defaultSplit={24} minSplit={18} maxSplit={45} gutter>
        {/* Dataset list. */}
        <Floater className="relative mr-3 flex min-h-0 flex-1 flex-col gap-2 overflow-auto [&>*]:shrink-0 p-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="w-full">
                <Plus aria-hidden /> New dataset <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => void createNew()}>Empty dataset</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSource('openapi')}>
                From OpenAPI
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSource('history')}>
                From history
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSource('redteam')}>
                Red-team cases
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="space-y-1">
            {datasetList.shown.map((d) => (
              <button
                type="button"
                key={d.id}
                aria-current={activeId === d.id ? 'true' : undefined}
                onClick={() => void switchTo(d.id)}
                className={cn(
                  'block w-full truncate rounded-sp-btn px-2.5 py-2 text-left text-sp-13 text-sp-text transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent',
                  activeId === d.id ? 'bg-sp-active' : 'hover:bg-sp-hover'
                )}
              >
                {d.name}
              </button>
            ))}
          </div>
          <ShowMore hidden={datasetList.hidden} onClick={datasetList.showMore} />
        </Floater>

        {/* Editor. */}
        <Floater className="relative min-h-0 flex-1 overflow-auto p-4">
          {active && draft && draft.datasetId === active.id ? (
            <div className="space-y-6">
              <div className="space-y-1.5">
                <div className="flex items-center gap-3">
                  <FieldLabel htmlFor="dataset-name">Name</FieldLabel>
                  {dirty && <span className="text-sp-11 text-warning">Unsaved changes</span>}
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    id="dataset-name"
                    className="min-w-0 flex-1"
                    value={draft.name}
                    onChange={(e) => patchDraft({ name: e.target.value, dirty: true })}
                  />
                  <Button className="h-9" onClick={save}>
                    Save dataset
                  </Button>
                  <Button
                    size="icon"
                    className="size-9"
                    variant="ghost"
                    aria-label="Delete dataset"
                    title="Delete dataset"
                    onClick={() => void handleDeleteClick()}
                  >
                    <Trash2 className="text-destructive" />
                  </Button>
                </div>
              </div>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="sp-label mr-auto">Cases ({cases.length})</span>
                  {cases.length > COLLAPSE_THRESHOLD && mode === 'structured' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setExpandedKeys((prev) =>
                          prev.size > 0 ? new Set() : new Set(cases.map((c) => c._key))
                        )
                      }
                    >
                      {expandedKeys.size > 0 ? 'Collapse all' : 'Expand all'}
                    </Button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    aria-label="Import dataset file"
                    accept=".jsonl,.csv,.json,.ndjson,text/csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void onImportFile(f);
                      e.target.value = '';
                    }}
                  />
                  <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                    Import file
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm">
                        Export <ChevronDown aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => exportCases('jsonl')}>
                        JSONL
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => exportCases('csv')}>CSV</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Segmented<EditMode>
                    size="sm"
                    ariaLabel="Case editor mode"
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'structured', label: 'Structured' },
                      { value: 'json', label: 'JSON' },
                    ]}
                  />
                </div>
                {mode === 'structured' ? (
                  <div className="space-y-2">
                    {cases.length === 0 && (
                      <p className="text-sp-12 text-sp-muted">No cases yet.</p>
                    )}
                    {caseList.shown.map((c, ci) => (
                      <DatasetCaseRow
                        key={c._key}
                        c={c}
                        index={ci}
                        isOpen={expandedKeys.has(c._key)}
                        onUpdate={updateCase}
                        onRemove={removeCase}
                        onToggle={toggleExpanded}
                      />
                    ))}
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" onClick={addCase}>
                        <Plus aria-hidden /> Add case
                      </Button>
                      <ShowMore hidden={caseList.hidden} onClick={caseList.showMore} />
                    </div>
                  </div>
                ) : (
                  <>
                    <Textarea
                      aria-label="Cases JSON"
                      value={draft.jsonText}
                      onChange={(e) => onJsonChange(e.target.value)}
                      className="min-h-[24rem] resize-none font-mono text-sp-13"
                    />
                    {jsonError && (
                      <p className="text-sp-11 text-destructive">Invalid JSON: {jsonError}</p>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <EmptyState message="Select or create a dataset." />
          )}
        </Floater>
      </ResizableLayout>

      <OpenApiGenDialog {...sourceProps('openapi')} />
      <ImportFromHistoryDialog {...sourceProps('history')} />
      <RedteamGenDialog {...sourceProps('redteam')} />
      <DeleteDatasetDialog />
      <DiscardChangesDialog />
      <ReplaceCasesDialog />
    </>
  );
}
