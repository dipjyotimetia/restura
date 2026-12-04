import type { KafkaRecordFieldIpc } from '../../../../electron/types/electron-api';

export interface KafkaSubjectSelection {
  subject: string;
  version: number | 'latest';
}

/** Schema-encoded IPC field: by subject + version when chosen, else by numeric id. */
function schemaField(
  data: string,
  schemaId: number | undefined,
  subject: KafkaSubjectSelection | undefined
): KafkaRecordFieldIpc | undefined {
  if (subject)
    return { encoding: 'schema', subject: subject.subject, version: subject.version, data };
  if (schemaId !== undefined) return { encoding: 'schema', schemaId, data };
  return undefined;
}

export interface KafkaProduceRecordInput {
  topic: string;
  key?: string;
  keyEncoding?: 'utf8' | 'base64';
  value: string | null;
  valueEncoding?: 'utf8' | 'base64';
  headers?: Record<string, string>;
  partition?: number;
  valueSchemaId?: number;
  keySchemaId?: number;
  valueSubject?: KafkaSubjectSelection;
  keySubject?: KafkaSubjectSelection;
}

/** The IPC `record` for one produce call (key/value encodings, schema fields, headers). */
export function buildKafkaProduceRecord(params: KafkaProduceRecordInput) {
  return {
    topic: params.topic,
    ...(params.key !== undefined
      ? {
          key:
            schemaField(params.key, params.keySchemaId, params.keySubject) ??
            ({ encoding: params.keyEncoding ?? 'utf8', data: params.key } as const),
        }
      : {}),
    value:
      params.value === null
        ? ({ encoding: 'null' } as const)
        : (schemaField(params.value, params.valueSchemaId, params.valueSubject) ?? {
            encoding: params.valueEncoding ?? 'utf8',
            data: params.value,
          }),
    ...(params.headers
      ? {
          headers: Object.entries(params.headers).map(([key, value]) => ({
            key: { encoding: 'utf8' as const, data: key },
            value: { encoding: 'utf8' as const, data: value },
          })),
        }
      : {}),
    ...(params.partition !== undefined ? { partition: params.partition } : {}),
  };
}
