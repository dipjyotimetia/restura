import { ChevronRight, RefreshCw, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { OptionSection } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Floater } from '@/components/ui/spatial';
import { kafkaManager } from '@/features/kafka/lib/kafkaManager';
import type { KafkaConnection } from '@/features/kafka/store/useKafkaStore';
import { cn } from '@/lib/shared/utils';
import type { KafkaGroupInfo } from '../../../../electron/types/electron-api';
import { KafkaAdvancedAdmin } from './KafkaAdvancedAdmin';
import { KafkaGroupInspector } from './KafkaGroupInspector';
import { KafkaTopicInspector } from './KafkaTopicInspector';
import { FIELD_CLASS, LabeledInput } from './shared';

const LIST_CAP = 50;

/**
 * Topic and consumer-group administration. All state is transient and belongs to
 * one cluster: mount it under a key per connection.
 */
export function KafkaAdminPanel({
  hidden = false,
  connection,
}: {
  /** Closed: keep what was listed, draw nothing. */
  hidden?: boolean;
  connection: KafkaConnection;
}) {
  const [topics, setTopics] = useState<string[] | null>(null);
  const [groups, setGroups] = useState<KafkaGroupInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingResource, setLoadingResource] = useState<'topics' | 'groups' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newTopicName, setNewTopicName] = useState('');
  const [newTopicPartitions, setNewTopicPartitions] = useState('1');
  const [newTopicReplication, setNewTopicReplication] = useState('1');
  const [topicFilter, setTopicFilter] = useState('');
  const [inspectTopicName, setInspectTopicName] = useState<string | null>(null);
  const [inspectGroupId, setInspectGroupId] = useState<string | null>(null);
  const [pendingTopicDelete, setPendingTopicDelete] = useState<string | null>(null);

  /** One operation at a time; the buttons come back however it ends. */
  const whileBusy = async <T,>(
    operation: Promise<T>,
    resource: 'topics' | 'groups' | null = null
  ): Promise<T> => {
    setBusy(true);
    setLoadingResource(resource);
    setError(null);
    try {
      return await operation;
    } finally {
      setLoadingResource(null);
      setBusy(false);
    }
  };
  const refreshTopics = async (): Promise<void> => {
    const result = await whileBusy(kafkaManager.listTopics(connection.id), 'topics');
    if (result.ok) setTopics(result.topics.slice().sort());
    else setError(result.error);
  };
  const refreshGroups = async (): Promise<void> => {
    const result = await whileBusy(kafkaManager.listGroups(connection.id), 'groups');
    if (result.ok) setGroups(result.groups);
    else setError(result.error);
  };
  const createTopic = async (): Promise<void> => {
    if (!newTopicName.trim()) return;
    const result = await whileBusy(
      kafkaManager.createTopic({
        connectionId: connection.id,
        topic: newTopicName.trim(),
        partitions: Math.max(1, Number(newTopicPartitions) || 1),
        replicationFactor: Math.max(1, Number(newTopicReplication) || 1),
      })
    );
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNewTopicName('');
    await refreshTopics();
  };
  const deleteTopic = async (topic: string): Promise<void> => {
    const result = await whileBusy(kafkaManager.deleteTopic(connection.id, topic));
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (inspectTopicName === topic) setInspectTopicName(null);
    await refreshTopics();
  };
  const normalizedTopicFilter = topicFilter.trim().toLowerCase();
  const filteredTopics =
    topics?.filter((topic) => topic.toLowerCase().includes(normalizedTopicFilter)) ?? [];

  const connected = connection.status === 'connected';

  if (hidden) return null;

  return (
    <Floater
      role="region"
      aria-label="Kafka admin"
      radius="panel"
      className="min-h-0 flex-1 space-y-6 overflow-auto p-4"
    >
      <ConfirmDialog
        open={pendingTopicDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingTopicDelete(null);
        }}
        title="Delete Kafka topic?"
        description={
          pendingTopicDelete
            ? `This permanently deletes topic "${pendingTopicDelete}" and its retained messages.`
            : ''
        }
        confirmText="Delete topic"
        variant="destructive"
        onConfirm={() => {
          if (!pendingTopicDelete) return;
          const topic = pendingTopicDelete;
          setPendingTopicDelete(null);
          void deleteTopic(topic);
        }}
      />
      {!connected && (
        <p className="text-sp-12 text-sp-muted">Connect to manage topics and consumer groups.</p>
      )}
      {error && (
        <p role="alert" className="text-sp-12 text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}

      <OptionSection
        title="Topics"
        aside={
          <ListButton
            label={topics === null ? 'List topics' : 'Refresh topics'}
            onClick={() => void refreshTopics()}
            disabled={!connected || busy}
          />
        }
      >
        {loadingResource === 'topics' && topics === null && (
          <p role="status" className="text-sp-12 text-sp-muted">
            Loading topics…
          </p>
        )}
        {topics?.length === 0 && (
          <p className="text-sp-12 text-sp-muted">This cluster has no topics.</p>
        )}
        {topics !== null && topics.length > 0 && (
          <>
            <Input
              type="search"
              aria-label="Filter topics"
              value={topicFilter}
              onChange={(event) => setTopicFilter(event.target.value)}
              placeholder="Filter topics"
              className={FIELD_CLASS}
            />
            {filteredTopics.length === 0 ? (
              <p className="py-2 text-sp-12 text-sp-muted">
                No topics match “{topicFilter.trim()}”.
              </p>
            ) : (
              <CappedList key={normalizedTopicFilter} items={filteredTopics} label="Kafka topics">
                {(topic) => (
                  <InspectRow
                    key={topic}
                    name={topic}
                    label={`Inspect topic ${topic}`}
                    open={inspectTopicName === topic}
                    disabled={!connected}
                    onToggle={() =>
                      setInspectTopicName((current) => (current === topic ? null : topic))
                    }
                    actions={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => setPendingTopicDelete(topic)}
                        disabled={busy}
                        className="text-sp-dim hover:text-danger"
                        title={`Delete topic ${topic}`}
                        aria-label={`Delete topic ${topic}`}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    }
                  >
                    <KafkaTopicInspector connectionId={connection.id} topic={topic} />
                  </InspectRow>
                )}
              </CappedList>
            )}
          </>
        )}
      </OptionSection>

      <OptionSection title="New topic">
        <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_7rem_9rem_auto]">
          <LabeledInput
            label="Topic name"
            value={newTopicName}
            onValueChange={setNewTopicName}
            placeholder="topic-name"
          />
          <LabeledInput
            label="Partitions"
            value={newTopicPartitions}
            onValueChange={setNewTopicPartitions}
            inputMode="numeric"
          />
          <LabeledInput
            label="Replication factor"
            value={newTopicReplication}
            onValueChange={setNewTopicReplication}
            inputMode="numeric"
          />
          <Button
            variant="outline"
            onClick={() => void createTopic()}
            disabled={!connected || busy || !newTopicName.trim()}
            className="justify-self-start"
          >
            Create topic
          </Button>
        </div>
      </OptionSection>

      <OptionSection
        title="Consumer groups"
        aside={
          <ListButton
            label={groups === null ? 'List groups' : 'Refresh groups'}
            onClick={() => void refreshGroups()}
            disabled={!connected || busy}
          />
        }
      >
        {loadingResource === 'groups' && groups === null && (
          <p role="status" className="text-sp-12 text-sp-muted">
            Loading consumer groups…
          </p>
        )}
        {groups?.length === 0 && (
          <p className="text-sp-12 text-sp-muted">This cluster has no consumer groups.</p>
        )}
        {groups !== null && groups.length > 0 && (
          <CappedList items={groups} label="Kafka consumer groups">
            {(group) => (
              <InspectRow
                key={group.id}
                name={group.id}
                label={`Inspect group ${group.id}`}
                detail={groupState(group.state)}
                open={inspectGroupId === group.id}
                disabled={!connected}
                onToggle={() =>
                  setInspectGroupId((current) => (current === group.id ? null : group.id))
                }
              >
                <KafkaGroupInspector
                  connectionId={connection.id}
                  groupId={group.id}
                  onDeleted={() => {
                    setInspectGroupId(null);
                    void refreshGroups();
                  }}
                />
              </InspectRow>
            )}
          </CappedList>
        )}
      </OptionSection>

      <OptionSection title="Advanced administration">
        <KafkaAdvancedAdmin connectionId={connection.id} />
      </OptionSection>
    </Floater>
  );
}

/** "PREPARING_REBALANCE" as a person writes it: "Preparing rebalance". */
function groupState(state: string): string {
  const words = state.replaceAll('_', ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function ListButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <Button size="sm" variant="ghost" onClick={onClick} disabled={disabled}>
      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> {label}
    </Button>
  );
}

/** The first rows, and the rest on demand. */
function CappedList<T>({
  items,
  label,
  children,
}: {
  items: readonly T[];
  label: string;
  children: (item: T) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? items : items.slice(0, LIST_CAP);
  return (
    <>
      <ul aria-label={label}>{shown.map(children)}</ul>
      {shown.length < items.length && (
        <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
          Show {items.length - shown.length} more
        </Button>
      )}
    </>
  );
}

/** A row that opens its details underneath itself. */
function InspectRow({
  name,
  label,
  detail,
  open,
  disabled,
  onToggle,
  actions,
  children,
}: {
  name: string;
  label: string;
  /** A fact beside the name. */
  detail?: string;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li>
      <div className="flex items-center gap-1 rounded-sp-btn hover:bg-sp-hover">
        <button
          type="button"
          onClick={onToggle}
          disabled={disabled}
          aria-label={label}
          aria-expanded={open}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sp-btn px-1.5 text-left text-sp-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent"
        >
          <ChevronRight
            className={cn('size-3.5 shrink-0 text-sp-muted', open && 'rotate-90')}
            aria-hidden="true"
          />
          <span className="truncate font-mono text-sp-text">{name}</span>
          {detail && <span className="ml-auto shrink-0 pr-2 text-sp-muted">{detail}</span>}
        </button>
        {actions}
      </div>
      {open && children}
    </li>
  );
}
