import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { OptionField } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { KafkaSubjectSelection } from '@/features/kafka/lib/kafkaManager';
import { formatSchemaText, generateSchemaExample } from '@/features/kafka/lib/schemaExample';
import { getElectronAPI } from '@/lib/shared/platform';
import { cn } from '@/lib/shared/utils';
import type { KafkaRegistrySchemaIpc } from '../../../../electron/types/electron-api';
import { OptionSelect } from './OptionSelect';
import { FIELD_CLASS } from './shared';

type SchemaSource = 'none' | 'subject' | 'id';

export interface SchemaRegistryFieldPickerProps {
  field: 'key' | 'value';
  connectionId: string;
  connected: boolean;
  topic: string;
  schemaId: string;
  onSchemaIdChange: (value: string) => void;
  subject: KafkaSubjectSelection | null;
  onSubjectChange: (value: KafkaSubjectSelection | null) => void;
  /** Receives a pretty-printed JSON example generated from the selected schema. */
  onGenerateExample: (json: string) => void;
}

const MAX_VISIBLE_SUBJECTS = 100;

const SCHEMA_TYPES: Record<string, string> = {
  AVRO: 'Avro',
  JSON: 'JSON Schema',
  PROTOBUF: 'Protobuf',
};

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Schema Registry selection for one produce field (#926, #982): pick a subject
 * (filtered to `<topic>-key` / `<topic>-value` by default) and a version or
 * "latest" — the main process resolves it to a schema ID at send time — or
 * fall back to a raw numeric schema ID. Shows the selected schema read-only and
 * can generate an example payload for Avro and JSON Schema.
 */
export function SchemaRegistryFieldPicker({
  field,
  connectionId,
  connected,
  topic,
  schemaId,
  onSchemaIdChange,
  subject,
  onSubjectChange,
  onGenerateExample,
}: SchemaRegistryFieldPickerProps) {
  const label = field === 'key' ? 'Key' : 'Value';
  const defaultSubject = topic ? `${topic}-${field}` : '';
  const [source, setSource] = useState<SchemaSource>(
    subject ? 'subject' : schemaId.trim() ? 'id' : 'none'
  );
  const [query, setQuery] = useState(subject?.subject ?? defaultSubject);
  const [subjects, setSubjects] = useState<string[] | null>(null);
  const [versions, setVersions] = useState<number[]>([]);
  const [schema, setSchema] = useState<KafkaRegistrySchemaIpc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [exampleError, setExampleError] = useState<string | null>(null);
  const api = getElectronAPI()?.kafka;
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;

  // Only the newest request in the current session may update the list.
  const subjectsRequest = useRef(0);
  const loadSubjects = useCallback(async () => {
    if (!api) return;
    const requestId = ++subjectsRequest.current;
    setError(null);
    try {
      const result = await api.registryListSubjects({ connectionId });
      if (requestId !== subjectsRequest.current) return;
      if (result.success) setSubjects(result.subjects ?? []);
      else setError(result.error ?? 'Could not list subjects.');
    } catch (err) {
      if (requestId !== subjectsRequest.current) return;
      setError(errorText(err, 'Could not list subjects.'));
    }
  }, [api, connectionId]);

  // A disconnect invalidates everything fetched for the previous session.
  useEffect(() => {
    if (!connected) {
      subjectsRequest.current += 1;
      setSubjects(null);
      setVersions([]);
      setSchema(null);
    }
  }, [connected]);

  useEffect(() => {
    if (source === 'subject' && connected && subjects === null) void loadSubjects();
  }, [source, connected, subjects, loadSubjects]);

  // Follow topic changes: the filter tracks `<topic>-<field>` until a subject is picked.
  const selectedSubject = subject?.subject;
  useEffect(() => {
    setQuery(selectedSubject ?? defaultSubject);
  }, [defaultSubject, selectedSubject]);

  // Pre-select the conventional `<topic>-<field>` subject once it is known to exist.
  useEffect(() => {
    if (source === 'subject' && !subject && subjects?.includes(defaultSubject)) {
      onSubjectChange({ subject: defaultSubject, version: 'latest' });
    }
  }, [source, subject, subjects, defaultSubject, onSubjectChange]);

  // Versions depend only on the subject; a version change must not refetch them.
  useEffect(() => {
    setVersions([]);
    setVersionsError(null);
    if (!api || !connected || source !== 'subject' || !selectedSubject) return;
    let stale = false;
    api
      .registryListVersions({ connectionId, subject: selectedSubject })
      .then((result) => {
        if (stale) return;
        if (result.success) setVersions(result.versions ?? []);
        else setVersionsError(result.error ?? 'Could not list versions.');
      })
      .catch((err: unknown) => {
        if (!stale) setVersionsError(errorText(err, 'Could not list versions.'));
      });
    return () => {
      stale = true;
    };
  }, [api, connected, connectionId, source, selectedSubject]);

  const selectedVersion = subject?.version;
  useEffect(() => {
    setSchema(null);
    setSchemaError(null);
    setExampleError(null);
    if (!api || !connected || source !== 'subject' || !selectedSubject) return;
    let stale = false;
    api
      .registryGetSchema({
        connectionId,
        subject: selectedSubject,
        version: selectedVersion ?? 'latest',
      })
      .then((result) => {
        if (stale) return;
        if (result.success && result.schema) setSchema(result.schema);
        else setSchemaError(result.error ?? 'Could not load the schema.');
      })
      .catch((err: unknown) => {
        if (!stale) setSchemaError(errorText(err, 'Could not load the schema.'));
      });
    return () => {
      stale = true;
    };
  }, [api, connected, connectionId, source, selectedSubject, selectedVersion]);

  const matching = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const all = subjects ?? [];
    return needle ? all.filter((s) => s.toLowerCase().includes(needle)) : all;
  }, [query, subjects]);
  const filtered = matching.slice(0, MAX_VISIBLE_SUBJECTS);

  const changeSource = (next: SchemaSource): void => {
    setSource(next);
    setError(null);
    if (next !== 'id') onSchemaIdChange('');
    if (next !== 'subject') onSubjectChange(null);
  };

  const generate = (): void => {
    if (!schema) return;
    const result = generateSchemaExample(schema.schemaType, schema.schema);
    if (result.ok) {
      setExampleError(null);
      onGenerateExample(result.json);
    } else {
      setExampleError(result.error);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <OptionField
          label={`${label} schema`}
          htmlFor={fid('source')}
          help={`With a schema, the ${field} is read as JSON and encoded when you produce it.`}
          className="w-44"
        >
          <OptionSelect<SchemaSource>
            id={fid('source')}
            value={source}
            onValueChange={changeSource}
            options={[
              { value: 'none', label: 'None' },
              { value: 'subject', label: 'Registry subject' },
              { value: 'id', label: 'Schema ID' },
            ]}
          />
        </OptionField>
        {source === 'id' && (
          <OptionField label={`${label} schema ID`} htmlFor={fid('id')} className="w-32">
            <Input
              id={fid('id')}
              type="number"
              min={1}
              value={schemaId}
              onChange={(event) => onSchemaIdChange(event.target.value)}
              className={FIELD_CLASS}
            />
          </OptionField>
        )}
        {source === 'subject' && (
          <>
            <OptionField
              label={`${label} subject`}
              htmlFor={fid('subject')}
              className="flex-1 basis-52"
            >
              <div className="flex gap-1">
                <Input
                  id={fid('subject')}
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search subjects"
                  className={FIELD_CLASS}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Refresh ${field} subjects`}
                  title="Refresh subjects"
                  disabled={!connected}
                  onClick={() => void loadSubjects()}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            </OptionField>
            {subject && (
              <OptionField
                label={`${label} schema version`}
                htmlFor={fid('version')}
                className="w-40"
              >
                <OptionSelect
                  id={fid('version')}
                  value={String(subject.version)}
                  onValueChange={(value) =>
                    onSubjectChange({
                      subject: subject.subject,
                      version: value === 'latest' ? 'latest' : Number(value),
                    })
                  }
                  options={[
                    { value: 'latest', label: 'Latest' },
                    ...[...versions]
                      .reverse()
                      .map((version) => ({ value: String(version), label: String(version) })),
                  ]}
                />
              </OptionField>
            )}
          </>
        )}
      </div>

      {source === 'subject' && (
        <>
          {!connected && (
            <p className="text-sp-12 text-sp-muted">Connect to list the registry subjects.</p>
          )}
          {subjects !== null &&
            (filtered.length === 0 ? (
              <p className="text-sp-12 text-sp-muted">No subjects match.</p>
            ) : (
              // Focusable so keyboard users can scroll a long subject list.
              <ul
                aria-label={`${label} subjects`}
                tabIndex={0}
                className="max-h-28 overflow-auto rounded-sp-btn bg-sp-field p-1"
              >
                {filtered.map((name) => (
                  <li key={name}>
                    <button
                      type="button"
                      aria-pressed={name === selectedSubject}
                      onClick={() => {
                        setQuery(name);
                        onSubjectChange({ subject: name, version: 'latest' });
                      }}
                      className={cn(
                        'w-full truncate rounded-sp-chip px-2 py-1 text-left font-mono text-sp-12 text-sp-text hover:bg-sp-hover',
                        name === selectedSubject && 'bg-sp-active'
                      )}
                    >
                      {name}
                    </button>
                  </li>
                ))}
              </ul>
            ))}
          {matching.length > MAX_VISIBLE_SUBJECTS && (
            <p className="text-sp-12 text-sp-muted">
              Showing {MAX_VISIBLE_SUBJECTS} of {matching.length} subjects. Search to narrow the
              list.
            </p>
          )}
          {connected && !subject && (
            <p className="text-sp-12 text-sp-muted">
              No schema is applied until you pick a subject.
            </p>
          )}
          {schema && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sp-12 text-sp-muted">
                <span>{SCHEMA_TYPES[schema.schemaType] ?? schema.schemaType}</span>
                <span>ID {schema.id}</span>
                <span>Version {schema.version}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={schema.schemaType === 'PROTOBUF'}
                  title={
                    schema.schemaType === 'PROTOBUF'
                      ? 'Examples work for Avro and JSON Schema only.'
                      : undefined
                  }
                  onClick={generate}
                >
                  Generate example
                </Button>
              </div>
              <pre
                aria-label={`${label} schema definition`}
                className="max-h-48 overflow-auto whitespace-pre-wrap rounded-sp-btn bg-sp-field p-2 font-mono text-sp-12 text-sp-text [overflow-wrap:anywhere]"
              >
                {formatSchemaText(schema.schemaType, schema.schema)}
              </pre>
              {exampleError && (
                <p role="alert" className="text-sp-12 text-danger">
                  {exampleError}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {[error, versionsError, schemaError].map(
        (message) =>
          message && (
            <p key={message} role="alert" className="text-sp-12 text-danger">
              {message}
            </p>
          )
      )}
    </div>
  );
}
