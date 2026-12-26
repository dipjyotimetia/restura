import { type ReactNode, useState } from 'react';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { OPTION_GRID, OptionSection } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { ipcErrorMessage } from '@/lib/shared/ipcErrorMessage';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { getElectronAPI } from '@/lib/shared/platform';
import type { ElectronKafkaAPI, KafkaAclIpc } from '../../../../electron/types/electron-api';
import { LabeledInput } from './shared';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-56" />
);

type Area = 'cluster' | 'topic' | 'acls' | 'quotas';

interface OperationResult {
  area: Area;
  label: string;
  value: unknown;
}

/** One folded group of operations. The last result shows in the group that ran it. */
function AdminArea({
  area,
  title,
  result,
  children,
}: {
  area: Area;
  title: string;
  result: OperationResult | null;
  children: ReactNode;
}) {
  return (
    <details>
      <summary className="cursor-pointer py-1 text-sp-13 text-sp-text">{title}</summary>
      <div className="space-y-4 pt-2 pb-4">
        {children}
        {result?.area === area && (
          <section role="status" aria-live="polite" className="space-y-1">
            <h4 className="sp-label">{result.label} result</h4>
            <CodeEditor
              value={JSON.stringify(result.value, null, 2)}
              language="json"
              readOnly
              height="224px"
              ariaLabel={`${result.label} result JSON`}
            />
          </section>
        )}
      </div>
    </details>
  );
}

export function KafkaAdvancedAdmin({ connectionId }: { connectionId: string }) {
  const [topic, setTopic] = useState('');
  const [partitionCount, setPartitionCount] = useState('1');
  const [configName, setConfigName] = useState('retention.ms');
  const [configValue, setConfigValue] = useState('');
  const [partition, setPartition] = useState('0');
  const [offset, setOffset] = useState('0');
  const [recordConfirmation, setRecordConfirmation] = useState('');
  const [topicConfirmation, setTopicConfirmation] = useState('');
  const [aclConfirmation, setAclConfirmation] = useState('');
  const [quotaConfirmation, setQuotaConfirmation] = useState('');
  const [aclJson, setAclJson] = useState(
    '{"resourceType":2,"resourceName":"orders","resourcePatternType":3,"principal":"User:restura","host":"*","operation":3,"permissionType":3}'
  );
  const [quotaEntity, setQuotaEntity] = useState('restura');
  const [quotaValue, setQuotaValue] = useState('1048576');
  const [result, setResult] = useState<OperationResult | null>(null);

  const api = getElectronAPI()?.kafka;
  const run = async (
    area: Area,
    label: string,
    operation: (kafka: ElectronKafkaAPI) => Promise<unknown>
  ): Promise<void> => {
    if (!api) return;
    try {
      setResult({ area, label, value: await operation(api) });
    } catch (error) {
      setResult({
        area,
        label,
        value: { success: false, error: ipcErrorMessage(error, `${label} failed`) },
      });
    }
  };
  const parseAcl = (): KafkaAclIpc => JSON.parse(aclJson) as KafkaAclIpc;

  const alterPhrase = `ALTER ${topic}`;
  const deletePhrase = `DELETE RECORDS ${topic}`;
  const canAlter = Boolean(api && topic) && topicConfirmation === alterPhrase;

  const changePartitions = (label: string, validateOnly: boolean) =>
    void run('topic', label, (kafka) =>
      kafka.createPartitions({
        connectionId,
        topic,
        count: Number(partitionCount),
        validateOnly,
        ...(validateOnly ? {} : { confirmation: topicConfirmation }),
      })
    );
  const changeConfig = (label: string, validateOnly: boolean) =>
    void run('topic', label, (kafka) =>
      kafka.alterTopicConfigs({
        connectionId,
        topic,
        configs: [{ name: configName, operation: 'set', value: configValue }],
        validateOnly,
        ...(validateOnly ? {} : { confirmation: topicConfirmation }),
      })
    );
  const changeQuota = (label: string, validateOnly: boolean) =>
    void run('quotas', label, (kafka) =>
      kafka.alterQuotas({
        connectionId,
        entities: [{ entityType: 'user', entityName: quotaEntity }],
        operations: [{ key: 'producer_byte_rate', value: Number(quotaValue), remove: false }],
        validateOnly,
        ...(validateOnly ? {} : { confirmation: quotaConfirmation }),
      })
    );

  return (
    <div className="space-y-1">
      <AdminArea area="cluster" title="Cluster metadata" result={result}>
        <Button
          size="sm"
          variant="outline"
          disabled={!api}
          onClick={() =>
            void run('cluster', 'Describe cluster', (kafka) =>
              kafka.describeCluster({ connectionId })
            )
          }
        >
          Describe cluster
        </Button>
      </AdminArea>

      <AdminArea area="topic" title="Topic partitions, config and records" result={result}>
        <LabeledInput label="Topic" value={topic} onValueChange={setTopic} />
        <OptionSection title="Change the topic">
          <div className={OPTION_GRID}>
            <LabeledInput
              label="New partition count"
              value={partitionCount}
              onValueChange={setPartitionCount}
              inputMode="numeric"
            />
            <LabeledInput label="Config name" value={configName} onValueChange={setConfigName} />
            <LabeledInput label="Config value" value={configValue} onValueChange={setConfigValue} />
            <LabeledInput
              label={`Type ${topic ? alterPhrase : 'ALTER <topic>'} to apply`}
              value={topicConfirmation}
              onValueChange={setTopicConfirmation}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!api || !topic}
              onClick={() => changePartitions('Validate partitions', true)}
            >
              Validate partitions
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!canAlter}
              onClick={() => changePartitions('Apply partitions', false)}
            >
              Apply partitions
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="ml-4"
              disabled={!api || !topic || !configName}
              onClick={() => changeConfig('Validate config', true)}
            >
              Validate config
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!canAlter || !configName}
              onClick={() => changeConfig('Apply config', false)}
            >
              Apply config
            </Button>
          </div>
        </OptionSection>
        <OptionSection title="Delete records">
          <div className={OPTION_GRID}>
            <LabeledInput
              label="Partition"
              value={partition}
              onValueChange={setPartition}
              inputMode="numeric"
            />
            <LabeledInput
              label="Before offset"
              value={offset}
              onValueChange={setOffset}
              inputMode="numeric"
            />
            <LabeledInput
              label={`Type ${topic ? deletePhrase : 'DELETE RECORDS <topic>'} to delete`}
              value={recordConfirmation}
              onValueChange={setRecordConfirmation}
            />
          </div>
          <Button
            size="sm"
            variant="destructive"
            disabled={!api || !topic || recordConfirmation !== deletePhrase}
            onClick={() =>
              void run('topic', 'Delete records', (kafka) =>
                kafka.deleteRecords({
                  connectionId,
                  topic,
                  partitions: [{ partition: Number(partition), offset }],
                  confirmation: recordConfirmation,
                })
              )
            }
          >
            Delete records before offset
          </Button>
        </OptionSection>
      </AdminArea>

      <AdminArea area="acls" title="ACLs" result={result}>
        <OptionSection title="ACL or filter as JSON">
          <CodeEditor
            value={aclJson}
            onChange={setAclJson}
            language="json"
            height="224px"
            showCopyButton={false}
            ariaLabel="ACL or filter as JSON"
            formatOnMount={false}
          />
        </OptionSection>
        <LabeledInput
          label="Type CREATE ACL to create, or DELETE ACLS to delete"
          value={aclConfirmation}
          onValueChange={setAclConfirmation}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!api}
            onClick={() =>
              void run('acls', 'Describe ACLs', (kafka) =>
                kafka.describeAcls({ connectionId, filter: parseAcl() })
              )
            }
          >
            Describe ACLs
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!api || aclConfirmation !== 'CREATE ACL'}
            onClick={() =>
              void run('acls', 'Create ACL', (kafka) =>
                kafka.createAcl({ connectionId, acl: parseAcl(), confirmation: aclConfirmation })
              )
            }
          >
            Create ACL
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={!api || aclConfirmation !== 'DELETE ACLS'}
            onClick={() =>
              void run('acls', 'Delete matching ACLs', (kafka) =>
                kafka.deleteAcls({
                  connectionId,
                  filter: parseAcl(),
                  confirmation: aclConfirmation,
                })
              )
            }
          >
            Delete matching ACLs
          </Button>
        </div>
      </AdminArea>

      <AdminArea area="quotas" title="Client quotas" result={result}>
        <div className={OPTION_GRID}>
          <LabeledInput label="User" value={quotaEntity} onValueChange={setQuotaEntity} />
          <LabeledInput
            label="Producer bytes per second"
            value={quotaValue}
            onValueChange={setQuotaValue}
            inputMode="numeric"
          />
          <LabeledInput
            label="Type ALTER QUOTAS to apply"
            value={quotaConfirmation}
            onValueChange={setQuotaConfirmation}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!api}
            onClick={() =>
              void run('quotas', 'Describe quotas', (kafka) =>
                kafka.describeQuotas({
                  connectionId,
                  entities: [{ entityType: 'user', entityName: quotaEntity }],
                })
              )
            }
          >
            Describe quotas
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!api}
            onClick={() => changeQuota('Validate quota', true)}
          >
            Validate quota
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!api || quotaConfirmation !== 'ALTER QUOTAS'}
            onClick={() => changeQuota('Apply quota', false)}
          >
            Apply quota
          </Button>
        </div>
      </AdminArea>
    </div>
  );
}
