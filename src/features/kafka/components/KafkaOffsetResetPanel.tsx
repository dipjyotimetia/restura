import { useEffect, useId, useMemo, useState } from 'react';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { OPTION_GRID, OptionField, OptionSection } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
import { type KafkaResetGroupOffsetsParams, kafkaManager } from '@/features/kafka/lib/kafkaManager';
import type {
  KafkaOffsetResetRow,
  KafkaOffsetResetSkip,
  KafkaOffsetResetTarget,
  KafkaPartitionLag,
} from '../../../../electron/types/electron-api';
import { AdminTable } from './AdminTable';
import { OptionSelect } from './OptionSelect';
import { LabeledInput } from './shared';

type AsyncResult = { ok: true } | { ok: false; error: string };
type Run = <R extends AsyncResult>(action: () => Promise<R>) => Promise<R>;

const partitionKey = (o: { topic: string; partition: number }): string =>
  `${o.topic}/${o.partition}`;

/** Scope sentinel — `*` is not a legal Kafka topic character, so it can't collide. */
const ALL_TOPICS = '*';

const TARGET_LABELS: Record<KafkaOffsetResetTarget, string> = {
  earliest: 'Earliest',
  latest: 'Latest',
  specific: 'Specific offsets',
  timestamp: 'Date and time',
  shift: 'Shift by records',
};

const SKIP_LABELS: Record<KafkaOffsetResetSkip['reason'], string> = {
  'no-committed-offset': 'no committed offset',
  'unknown-topic': 'topic deleted',
};

const NOTE_LABELS: Record<NonNullable<KafkaOffsetResetRow['note']>, string> = {
  'timestamp-fallback-latest': 'No later record, moved to the latest',
  'clamped-earliest': 'Stopped at the earliest',
  'clamped-latest': 'Stopped at the latest',
};

interface Outcome {
  kind: 'preview' | 'applied';
  offsets: KafkaOffsetResetRow[];
  skipped: KafkaOffsetResetSkip[];
}

/**
 * Consumer-group offset reset + delete-offsets (KIP-496) controls for the group
 * inspector. Targets: earliest / latest / specific / timestamp / shift, scoped to
 * one committed topic or every committed topic. "Preview" runs a dry run and
 * shows the planned offsets; applying and deleting are confirm-gated. The group
 * must be inactive — main rejects otherwise and the error surfaces inline.
 */
export function KafkaOffsetResetPanel({
  connectionId,
  groupId,
  offsets,
  busy,
  run,
  onChanged,
}: {
  connectionId: string;
  groupId: string;
  offsets: KafkaPartitionLag[];
  busy: boolean;
  run: Run;
  onChanged: () => Promise<void>;
}) {
  const uid = useId();
  const [scope, setScope] = useState('');
  const [to, setTo] = useState<KafkaOffsetResetTarget>('latest');
  // Keyed by `topic/partition` so edits never carry over between topics.
  const [specific, setSpecific] = useState<Record<string, string>>({});
  const [dateTime, setDateTime] = useState('');
  const [shift, setShift] = useState('');
  const [confirm, setConfirm] = useState<'reset' | 'delete' | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [deletedNote, setDeletedNote] = useState<string | null>(null);

  const committedTopics = useMemo(
    () => Array.from(new Set(offsets.map((o) => o.topic))).sort(),
    [offsets]
  );
  const allTopics = scope === ALL_TOPICS;
  const scopePartitions = useMemo(
    () => (allTopics ? [] : offsets.filter((offset) => offset.topic === scope)),
    [offsets, scope, allTopics]
  );

  // Keep the scope selection valid as offsets load / change.
  useEffect(() => {
    if (committedTopics.length === 0) {
      if (scope !== '') setScope('');
    } else if (scope !== ALL_TOPICS && !committedTopics.includes(scope)) {
      setScope(committedTopics[0] ?? '');
    }
  }, [committedTopics, scope]);

  // Seed each in-scope partition from its own committed offset; keep earlier edits.
  useEffect(() => {
    setSpecific((current) => {
      const missing = scopePartitions.filter((o) => current[partitionKey(o)] === undefined);
      if (missing.length === 0) return current;
      const next = { ...current };
      for (const o of missing) next[partitionKey(o)] = o.committed ?? '0';
      return next;
    });
  }, [scopePartitions]);

  // Choosing a different scope or target discards any shown result. (User-driven
  // only: the scope effect above also fires when a refresh drops a topic.)
  const clearResults = (): void => {
    setOutcome(null);
    setDeletedNote(null);
  };
  const changeScope = (value: string): void => {
    clearResults();
    setScope(value);
  };
  const changeTarget = (value: KafkaOffsetResetTarget): void => {
    clearResults();
    setTo(value);
  };

  // Any input change invalidates a pending confirmation and a stale preview.
  useEffect(() => {
    setConfirm(null);
    setOutcome((current) => (current?.kind === 'preview' ? null : current));
  }, [scope, to, specific, dateTime, shift]);

  useEffect(() => {
    if (allTopics && to === 'specific') setTo('latest');
  }, [allTopics, to]);

  const timestampMs = dateTime ? new Date(dateTime).getTime() : Number.NaN;
  const invalid =
    !scope ||
    (to === 'specific' &&
      scopePartitions.some((o) => !/^\d+$/.test(specific[partitionKey(o)]?.trim() ?? ''))) ||
    (to === 'timestamp' && !(Number.isFinite(timestampMs) && timestampMs >= 0)) ||
    (to === 'shift' && !/^[+-]?\d{1,15}$/.test(shift.trim()));

  const buildParams = (dryRun: boolean): KafkaResetGroupOffsetsParams => ({
    connectionId,
    groupId,
    ...(allTopics ? { allTopics: true } : { topic: scope }),
    to,
    ...(to === 'specific'
      ? {
          partitions: scopePartitions.map((o) => ({
            partition: o.partition,
            offset: specific[partitionKey(o)]?.trim() ?? '',
          })),
        }
      : {}),
    ...(to === 'timestamp' ? { timestamp: timestampMs } : {}),
    ...(to === 'shift' ? { shift: Number(shift.trim()) } : {}),
    ...(dryRun ? { dryRun: true } : {}),
  });

  const submitReset = async (dryRun: boolean): Promise<void> => {
    if (invalid) return;
    setConfirm(null);
    setDeletedNote(null);
    const result = await run(() => kafkaManager.resetGroupOffsets(buildParams(dryRun)));
    if (!result.ok) return;
    setOutcome({
      kind: dryRun ? 'preview' : 'applied',
      offsets: result.offsets,
      skipped: result.skipped,
    });
    if (!dryRun) await onChanged();
  };

  const submitDelete = async (): Promise<void> => {
    if (!scope) return;
    setConfirm(null);
    setOutcome(null);
    const result = await run(() =>
      kafkaManager.deleteGroupOffsets({
        connectionId,
        groupId,
        ...(allTopics ? { allTopics: true } : { topic: scope }),
      })
    );
    if (!result.ok) return;
    const count = result.deleted.reduce((sum, t) => sum + t.partitions.length, 0);
    const skippedNote =
      result.skipped.length > 0
        ? ` Skipped ${result.skipped.length} on topics that no longer exist.`
        : '';
    setDeletedNote(
      `Deleted the committed offsets of ${count} partition${count === 1 ? '' : 's'}.${skippedNote}`
    );
    await onChanged();
  };

  if (committedTopics.length === 0) return null;
  const scopeLabel = allTopics ? 'every committed topic' : `"${scope}"`;
  const targets = (Object.keys(TARGET_LABELS) as KafkaOffsetResetTarget[]).filter(
    (target) => !(allTopics && target === 'specific')
  );

  return (
    <OptionSection
      title="Reset offsets"
      aside={
        <HelpTip label="Reset offsets">
          Offsets can be reset or deleted only while the group has no active members.
        </HelpTip>
      }
    >
      <div className={OPTION_GRID}>
        <OptionField label="Topic" htmlFor={`${uid}-scope`}>
          <OptionSelect
            id={`${uid}-scope`}
            value={scope}
            onValueChange={changeScope}
            options={[
              { value: ALL_TOPICS, label: 'All committed topics' },
              ...committedTopics.map((topic) => ({ value: topic, label: topic })),
            ]}
          />
        </OptionField>
        <OptionField label="Reset to" htmlFor={`${uid}-target`}>
          <OptionSelect<KafkaOffsetResetTarget>
            id={`${uid}-target`}
            value={to}
            onValueChange={changeTarget}
            options={targets.map((value) => ({ value, label: TARGET_LABELS[value] }))}
          />
        </OptionField>
        {to === 'specific' &&
          scopePartitions.map((offset) => (
            <LabeledInput
              key={offset.partition}
              label={`Offset for partition ${offset.partition}`}
              value={specific[partitionKey(offset)] ?? ''}
              onValueChange={(value) =>
                setSpecific((current) => ({ ...current, [partitionKey(offset)]: value }))
              }
              inputMode="numeric"
            />
          ))}
        {to === 'timestamp' && (
          <LabeledInput
            label="Date and time"
            help="Each partition moves to its first record at or after this time. Without one, it moves to the latest."
            type="datetime-local"
            step="1"
            value={dateTime}
            onValueChange={setDateTime}
          />
        )}
        {to === 'shift' && (
          <LabeledInput
            label="Shift by"
            help="Moves each committed offset by this many records, within the log. A partition with no committed offset is skipped."
            value={shift}
            onValueChange={setShift}
            inputMode="numeric"
            placeholder="-100 or +50"
          />
        )}
      </div>

      <InlineConfirm
        open={confirm === 'reset'}
        onOpenChange={(open) => setConfirm(open ? 'reset' : null)}
        title={`Reset the offsets of ${scopeLabel}?`}
        confirmText="Reset offsets"
        variant="destructive"
        onConfirm={() => void submitReset(false)}
      />
      <InlineConfirm
        open={confirm === 'delete'}
        onOpenChange={(open) => setConfirm(open ? 'delete' : null)}
        title={`Delete the committed offsets of ${scopeLabel}?`}
        confirmText="Delete offsets"
        variant="destructive"
        onConfirm={() => void submitDelete()}
      />
      {!confirm && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void submitReset(true)}
            disabled={busy || invalid}
          >
            Preview reset
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirm('reset')}
            disabled={busy || invalid}
          >
            Reset offsets
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirm('delete')}
            disabled={busy || !scope}
            className="ml-auto text-danger hover:text-danger"
          >
            Delete offsets
          </Button>
        </div>
      )}
      {outcome && <OffsetOutcomeTable outcome={outcome} />}
      {deletedNote && <p className="text-sp-12 text-sp-muted">{deletedNote}</p>}
    </OptionSection>
  );
}

function OffsetOutcomeTable({ outcome }: { outcome: Outcome }) {
  return (
    <div className="space-y-1 text-sp-12" data-testid="kafka-offset-outcome">
      <p className="text-sp-text">
        {outcome.kind === 'preview' ? 'Preview. Nothing has changed yet.' : 'Offsets reset.'}
      </p>
      {outcome.skipped.map((skipped) => (
        <p key={partitionKey(skipped)} className="text-warning">
          Skipped {skipped.topic} partition {skipped.partition} ({SKIP_LABELS[skipped.reason]}).
        </p>
      ))}
      {outcome.offsets.length > 0 && (
        <AdminTable
          columns={[
            { label: 'Topic' },
            { label: 'Partition' },
            { label: 'Current', numeric: true },
            { label: 'New', numeric: true },
            { label: 'Note' },
          ]}
          rows={outcome.offsets.map((row) => ({
            key: partitionKey(row),
            cells: [
              <span key="topic" className="font-mono">
                {row.topic}
              </span>,
              row.partition,
              row.previous ?? 'None',
              row.offset,
              row.note ? NOTE_LABELS[row.note] : null,
            ],
          }))}
        />
      )}
    </div>
  );
}
