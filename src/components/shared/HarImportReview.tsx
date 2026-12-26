import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { HarImportPreview } from '@/features/collections/lib/importers';
import { describeImportWarning } from '@/features/collections/lib/importers/types';
import { plural } from '@/lib/shared/plural';

const MAX_WARNINGS_SHOWN = 50;
/** Requests listed per page of the capture before "Show more". */
const ENTRIES_SHOWN = 20;

interface HarImportReviewProps {
  preview: HarImportPreview;
  selectedEntries: ReadonlySet<string>;
  selectedEnvironments: ReadonlySet<string>;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onToggleEntry: (entryId: string) => void;
  onToggleEnvironment: (candidateId: string) => void;
  onChooseAnotherFile: () => void;
  onConfirm: () => void;
}

/** Review-only HAR UI. It receives sanitized data and cannot persist it itself. */
export function HarImportReview({
  preview,
  selectedEntries,
  selectedEnvironments,
  onSelectAll,
  onSelectNone,
  onToggleEntry,
  onToggleEnvironment,
  onChooseAnotherFile,
  onConfirm,
}: HarImportReviewProps) {
  const warnings = [...new Set(preview.warnings.map(describeImportWarning))];
  return (
    <section className="space-y-4" aria-label="HAR review">
      <div>
        <h2 className="text-sp-13 font-semibold text-sp-text">Review HAR import</h2>
        <p className="mt-1 text-sp-12 text-sp-muted">
          Credentials are redacted. Nothing is saved until you import.
        </p>
      </div>
      {preview.warnings.length > 0 && (
        <div className="rounded-sp-card bg-warning/10 p-3 text-sp-12 text-sp-text">
          <p className="font-medium text-warning">
            {plural(preview.warnings.length, 'conversion warning')}
          </p>
          <ul className="mt-1 max-h-32 space-y-1 overflow-y-auto">
            {warnings.slice(0, MAX_WARNINGS_SHOWN).map((text) => (
              <li key={text} className="break-words">
                {text}
              </li>
            ))}
            {warnings.length > MAX_WARNINGS_SHOWN && (
              <li>and {warnings.length - MAX_WARNINGS_SHOWN} more</li>
            )}
          </ul>
        </div>
      )}
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={onSelectAll}>
          Select all
        </Button>
        <Button variant="outline" size="sm" onClick={onSelectNone}>
          Select none
        </Button>
      </div>
      {preview.groups.map((group) => (
        <HarGroup
          key={group.id}
          group={group}
          selectedEntries={selectedEntries}
          onToggleEntry={onToggleEntry}
        />
      ))}
      {preview.environmentCandidates.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sp-12 font-medium text-sp-text">Environments</h3>
          {preview.environmentCandidates.map((candidate) => (
            <label key={candidate.id} className="flex items-center gap-2 text-sp-12 text-sp-text">
              <Checkbox
                checked={selectedEnvironments.has(candidate.id)}
                onCheckedChange={() => onToggleEnvironment(candidate.id)}
                aria-label={`Create ${candidate.name}`}
              />
              Create {candidate.name} with <code>baseUrl={candidate.baseUrl}</code>
            </label>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Button onClick={onConfirm} disabled={selectedEntries.size === 0}>
          Import selected requests
        </Button>
        <Button variant="outline" onClick={onChooseAnotherFile}>
          Choose another file
        </Button>
      </div>
    </section>
  );
}

/** One page or origin of the capture, with the requests it made. */
function HarGroup({
  group,
  selectedEntries,
  onToggleEntry,
}: {
  group: HarImportPreview['groups'][number];
  selectedEntries: ReadonlySet<string>;
  onToggleEntry: (entryId: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const hidden = showAll ? 0 : Math.max(0, group.entries.length - ENTRIES_SHOWN);
  return (
    <div>
      <h3 className="mb-1 text-sp-12 font-medium text-sp-text">{group.name}</h3>
      {group.entries.slice(0, group.entries.length - hidden).map((entry) => (
        <label
          key={entry.id}
          className="-mx-2 flex items-start gap-2 rounded-sp-btn px-2 py-1.5 hover:bg-sp-hover"
        >
          <Checkbox
            checked={selectedEntries.has(entry.id)}
            onCheckedChange={() => onToggleEntry(entry.id)}
            aria-label={`Select ${entry.name}`}
          />
          <span className="min-w-0 text-sp-12 text-sp-text">
            <span className="font-mono">{entry.name}</span>
            <span className="ml-2 break-all text-sp-muted">{entry.url}</span>
            {entry.unselectedReason && (
              <span className="ml-2 text-sp-muted">
                {entry.unselectedReason === 'duplicate'
                  ? 'Not ticked: same as an earlier request'
                  : 'Not ticked: page asset'}
              </span>
            )}
            {entry.stateChanging && (
              <span className="ml-2 text-warning">Can change data on the server</span>
            )}
          </span>
        </label>
      ))}
      {hidden > 0 && (
        <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => setShowAll(true)}>
          Show {hidden} more
        </Button>
      )}
    </div>
  );
}
