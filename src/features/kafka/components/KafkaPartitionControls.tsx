import { useEffect, useId, useMemo, useState } from 'react';
import { OPTION_GRID, OptionField } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { resolveKafkaList } from '@/features/kafka/lib/kafkaVariables';
import {
  type KafkaSeekTarget,
  type KafkaTopicPartition,
  pauseKafkaPartitions,
  resumeKafkaPartitions,
  seekKafkaPartition,
} from '@/features/kafka/lib/partitionControl';
import { type KafkaConnection, useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { OptionSelect } from './OptionSelect';
import { LabeledInput } from './shared';

interface PartitionRow extends KafkaTopicPartition {
  key: string;
  lag?: string;
  lastOffset?: string;
}

const rowKey = (topic: string, partition: number) => `${topic}:${partition}`;

/**
 * Assigned partitions come from the lag monitor (-1 = not assigned to this
 * member); partitions of the subscribed topics that delivered records are added
 * too, so the table is useful before the first lag tick. The log also holds
 * records of earlier subscriptions, which can't be paused or sought any more.
 */
function partitionRows(connection: KafkaConnection): PartitionRow[] {
  const rows = new Map<string, PartitionRow>();
  for (const { topic, offsets } of connection.consumer.lag ?? []) {
    offsets.forEach((lag, partition) => {
      if (lag === '-1') return;
      rows.set(rowKey(topic, partition), { key: rowKey(topic, partition), topic, partition, lag });
    });
  }
  const topics = new Set([
    ...resolveKafkaList(connection.consumer.topics).values,
    ...(connection.consumer.lag ?? []).map(({ topic }) => topic),
  ]);
  for (const m of connection.messages) {
    if (!topics.has(m.topic)) continue;
    if (m.direction !== 'received' || m.partition === undefined || m.offset === undefined) continue;
    const key = rowKey(m.topic, m.partition);
    const row = rows.get(key) ?? { key, topic: m.topic, partition: m.partition };
    if (row.lastOffset === undefined || BigInt(m.offset) > BigInt(row.lastOffset)) {
      row.lastOffset = m.offset;
    }
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) =>
    a.topic === b.topic ? a.partition - b.partition : a.topic.localeCompare(b.topic)
  );
}

type SeekKind = KafkaSeekTarget['kind'];

function seekTarget(kind: SeekKind, draft: string): KafkaSeekTarget | undefined {
  if (kind === 'offset') {
    const offset = draft.trim();
    return /^\d+$/.test(offset) ? { kind, offset } : undefined;
  }
  const ms = new Date(draft).getTime();
  return Number.isFinite(ms) && ms >= 0 ? { kind, timestamp: String(ms) } : undefined;
}

/**
 * Live per-partition controls for a subscribed consumer (desktop): pause or
 * resume single partitions and seek one to an offset or timestamp without
 * resubscribing (#942).
 */
export function KafkaPartitionControls({ connection }: { connection: KafkaConnection }) {
  const subscribed = connection.consumer.status === 'subscribed';
  const rows = useMemo(() => partitionRows(connection), [connection]);
  // In the store (not local state) so it survives tab switches; cleared when the subscription ends.
  const paused = new Set(connection.consumer.pausedPartitions ?? []);
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [seekKey, setSeekKey] = useState('');
  const [seekKind, setSeekKind] = useState<SeekKind>('offset');
  const [seekDraft, setSeekDraft] = useState('');

  useEffect(() => {
    if (!subscribed) setStatus(null);
  }, [subscribed]);

  if (!subscribed) return null;

  const selected = rows.find((r) => r.key === seekKey) ?? rows[0];
  const target = seekTarget(seekKind, seekDraft);

  const togglePartition = async (row: PartitionRow) => {
    const isPaused = paused.has(row.key);
    setBusy(true);
    const partitions = [{ topic: row.topic, partition: row.partition }];
    const result = isPaused
      ? await resumeKafkaPartitions(connection.id, partitions)
      : await pauseKafkaPartitions(connection.id, partitions);
    setBusy(false);
    if (!result.ok) {
      setStatus({ text: result.error, error: true });
      return;
    }
    useKafkaStore.getState().updateConsumer(connection.id, {
      pausedPartitions: result.paused.map((p) => rowKey(p.topic, p.partition)),
    });
    setStatus({
      text: `${isPaused ? 'Resumed' : 'Paused'} ${row.topic} partition ${row.partition}`,
    });
  };

  const seek = async () => {
    if (!selected || !target) return;
    setBusy(true);
    const result = await seekKafkaPartition(
      connection.id,
      { topic: selected.topic, partition: selected.partition },
      target
    );
    setBusy(false);
    setStatus(
      result.ok
        ? {
            text: `${selected.topic} partition ${selected.partition} ${
              paused.has(selected.key) ? 'will resume' : 'now reads'
            } from offset ${result.offset}`,
          }
        : { text: result.error, error: true }
    );
  };

  return (
    <section aria-labelledby={`${ids}-heading`} className="space-y-2">
      <h3 id={`${ids}-heading`} className="sp-label">
        Partitions
      </h3>
      {rows.length === 0 ? (
        <p className="text-sp-12 text-sp-muted">
          Partitions appear once the consumer is assigned or receives records.
        </p>
      ) : (
        <>
          <table className="w-full text-left text-sp-12 tabular-nums">
            <thead className="text-sp-muted">
              <tr>
                <th className="py-1 font-normal">Topic</th>
                <th className="py-1 font-normal">Partition</th>
                <th className="py-1 font-normal">Lag</th>
                <th className="py-1 font-normal">Last offset</th>
                <th className="py-1">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isPaused = paused.has(row.key);
                return (
                  <tr key={row.key} className={isPaused ? 'text-sp-dim' : undefined}>
                    <td className="py-0.5 font-mono">{row.topic}</td>
                    <td className="py-0.5">{row.partition}</td>
                    <td className="py-0.5">{row.lag}</td>
                    <td className="py-0.5">{row.lastOffset}</td>
                    <td className="py-0.5 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="w-20"
                        disabled={busy}
                        aria-label={`${isPaused ? 'Resume' : 'Pause'} ${row.topic} partition ${row.partition}`}
                        onClick={() => void togglePartition(row)}
                      >
                        {isPaused ? 'Resume' : 'Pause'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className={OPTION_GRID}>
            <OptionField label="Seek partition" htmlFor={`${ids}-seek-partition`}>
              <OptionSelect
                id={`${ids}-seek-partition`}
                value={selected?.key ?? ''}
                onValueChange={setSeekKey}
                options={rows.map((row) => ({
                  value: row.key,
                  label: `${row.topic} partition ${row.partition}`,
                }))}
              />
            </OptionField>
            <OptionField label="To" htmlFor={`${ids}-seek-kind`}>
              <OptionSelect<SeekKind>
                id={`${ids}-seek-kind`}
                value={seekKind}
                onValueChange={(kind) => {
                  setSeekKind(kind);
                  setSeekDraft('');
                }}
                options={[
                  { value: 'offset', label: 'Offset' },
                  { value: 'timestamp', label: 'Time' },
                ]}
              />
            </OptionField>
            <LabeledInput
              label={seekKind === 'offset' ? 'Offset' : 'Time'}
              id={`${ids}-seek-value`}
              type={seekKind === 'offset' ? 'text' : 'datetime-local'}
              inputMode={seekKind === 'offset' ? 'numeric' : undefined}
              value={seekDraft}
              onValueChange={setSeekDraft}
            />
            <Button
              variant="outline"
              disabled={busy || !target}
              onClick={() => void seek()}
              className="justify-self-start"
            >
              Seek
            </Button>
          </div>
        </>
      )}
      {/* Always mounted so screen readers announce each update. */}
      <p
        role="status"
        className={`min-h-4 text-sp-12 ${status?.error ? 'text-danger' : 'text-sp-muted'}`}
      >
        {status?.text}
      </p>
    </section>
  );
}
