import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ToggleField } from '@/components/ui/spatial';
import { kafkaManager } from '@/features/kafka/lib/kafkaManager';
import type {
  KafkaPartitionWatermark,
  KafkaTopicConfigEntry,
} from '../../../../electron/types/electron-api';
import { AdminTable } from './AdminTable';
import { useInspectorFetch } from './useInspectorFetch';

/**
 * A topic's partitions (first and next offset, message count) and broker
 * settings, under its row in the topic list. Reads on open and on Refresh.
 */
export function KafkaTopicInspector({
  connectionId,
  topic,
}: {
  connectionId: string;
  topic: string;
}) {
  const [partitions, setPartitions] = useState<KafkaPartitionWatermark[] | null>(null);
  const [config, setConfig] = useState<KafkaTopicConfigEntry[] | null>(null);
  const [showDefaults, setShowDefaults] = useState(false);

  const { busy, error, refresh } = useInspectorFetch(
    `${connectionId}:${topic}`,
    async (isCurrent) => {
      const result = await kafkaManager.inspectTopic(connectionId, topic);
      if (result.ok && isCurrent()) {
        setPartitions(result.partitions);
        setConfig(result.config);
      }
      return result;
    }
  );

  const visibleConfig = (config ?? []).filter((c) => showDefaults || !c.isDefault);

  return (
    <div role="region" aria-label={`Topic ${topic}`} className="space-y-3 px-2 pt-1 pb-4">
      <div className="flex items-start gap-3">
        {error && (
          <p role="alert" className="text-sp-12 text-danger [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
        {!error && partitions === null && (
          <p className="text-sp-12 text-sp-muted">Loading topic…</p>
        )}
        {partitions && !error && (
          <AdminTable
            columns={[
              { label: 'Partition' },
              { label: 'First offset', numeric: true },
              { label: 'Next offset', numeric: true },
              { label: 'Messages', numeric: true },
            ]}
            rows={partitions.map((p) => ({
              key: String(p.partition),
              cells: [p.partition, p.low, p.high, Number(p.count).toLocaleString()],
            }))}
          />
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void refresh()}
          disabled={busy}
          className="ml-auto"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh topic
        </Button>
      </div>

      {config && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h4 className="sp-label">Config</h4>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is a button inside ToggleField */}
            <label className="flex items-center gap-2 text-sp-12 text-sp-muted">
              <ToggleField
                size="sm"
                checked={showDefaults}
                onChange={setShowDefaults}
                ariaLabel="Show defaults"
              />
              Show defaults
            </label>
          </div>
          {visibleConfig.length === 0 ? (
            <p className="text-sp-12 text-sp-muted">
              {config.length === 0 ? 'No config.' : 'Every value is the broker default.'}
            </p>
          ) : (
            <dl className="grid max-h-56 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1 overflow-auto font-mono text-sp-12">
              {visibleConfig.map((c) => (
                <div key={c.name} className="contents">
                  <dt className="text-sp-muted [overflow-wrap:anywhere]" title={c.source}>
                    {c.name}
                  </dt>
                  <dd className="text-sp-text [overflow-wrap:anywhere]">
                    {c.isSensitive ? '••••••' : (c.value ?? 'Not set')}
                    {c.isDefault && <span className="font-sans text-sp-dim"> default</span>}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}
