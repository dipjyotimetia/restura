import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
import { kafkaManager } from '@/features/kafka/lib/kafkaManager';
import type {
  KafkaGroupDescription,
  KafkaPartitionLag,
} from '../../../../electron/types/electron-api';
import { AdminTable } from './AdminTable';
import { KafkaOffsetResetPanel } from './KafkaOffsetResetPanel';
import { useInspectorFetch } from './useInspectorFetch';

/**
 * A consumer group's members, committed offsets and lag, under its row in the
 * group list, with offset reset (KafkaOffsetResetPanel) and delete. Those need
 * an inactive group; the broker's refusal shows here.
 */
export function KafkaGroupInspector({
  connectionId,
  groupId,
  onDeleted,
}: {
  connectionId: string;
  groupId: string;
  onDeleted: () => void;
}) {
  const [group, setGroup] = useState<KafkaGroupDescription | null>(null);
  const [offsets, setOffsets] = useState<KafkaPartitionLag[] | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const { busy, error, refresh, run } = useInspectorFetch(
    `${connectionId}:${groupId}`,
    async (isCurrent) => {
      const result = await kafkaManager.inspectGroup(connectionId, groupId);
      if (result.ok && isCurrent()) {
        setGroup(result.group);
        setOffsets(result.offsets);
      }
      return result;
    }
  );

  const handleDelete = async (): Promise<void> => {
    const result = await run(() => kafkaManager.deleteGroup(connectionId, groupId));
    if (result.ok) onDeleted();
  };

  return (
    <div role="region" aria-label={`Group ${groupId}`} className="space-y-4 px-2 pt-1 pb-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          {error && (
            <p role="alert" className="text-sp-12 text-danger [overflow-wrap:anywhere]">
              {error}
            </p>
          )}
          {!group && !error && <p className="text-sp-12 text-sp-muted">Loading group…</p>}
          {group && (
            <>
              <h4 className="sp-label">Members</h4>
              {group.members.length === 0 ? (
                <p className="text-sp-12 text-sp-text">No active members.</p>
              ) : (
                <ul className="space-y-1 font-mono text-sp-12">
                  {group.members.map((m) => (
                    <li key={m.memberId} className="flex flex-wrap gap-x-4">
                      <span className="text-sp-text">{m.clientId || m.memberId}</span>
                      <span className="text-sp-muted">{m.clientHost}</span>
                      {m.assignments.map((a) => (
                        <span key={a.topic} className="text-sp-muted">
                          {a.topic}[{a.partitions.join(',')}]
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={busy}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh group
        </Button>
      </div>

      {offsets && (
        <div className="space-y-1">
          <h4 className="sp-label">Committed offsets</h4>
          {offsets.length === 0 ? (
            <p className="text-sp-12 text-sp-text">No committed offsets.</p>
          ) : (
            <AdminTable
              columns={[
                { label: 'Topic' },
                { label: 'Partition' },
                { label: 'Committed', numeric: true },
                { label: 'Log end', numeric: true },
                { label: 'Lag', numeric: true },
              ]}
              rows={offsets.map((o) => {
                const lag = Number(o.lag);
                return {
                  key: `${o.topic}/${o.partition}`,
                  cells: [
                    <span key="topic" className="font-mono">
                      {o.topic}
                    </span>,
                    o.partition,
                    o.committed ?? 'None',
                    o.logEnd,
                    <span key="lag" className={lag > 0 ? 'text-warning' : undefined}>
                      {lag.toLocaleString()}
                    </span>,
                  ],
                };
              })}
            />
          )}
        </div>
      )}

      {offsets && (
        <KafkaOffsetResetPanel
          // Remount per group so preview/applied results and inputs never leak.
          key={`${connectionId}:${groupId}`}
          connectionId={connectionId}
          groupId={groupId}
          offsets={offsets}
          busy={busy}
          run={run}
          onChanged={refresh}
        />
      )}

      <InlineConfirm
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={`Delete group "${groupId}"?`}
        description="This also deletes its committed offsets."
        confirmText="Delete group"
        variant="destructive"
        onConfirm={() => void handleDelete()}
      />
      {!confirmingDelete && (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirmingDelete(true)}
            disabled={busy}
            className="text-danger hover:text-danger"
          >
            Delete group
          </Button>
          <HelpTip label="Delete group">
            Only a group with no active members can be deleted.
          </HelpTip>
        </div>
      )}
    </div>
  );
}
