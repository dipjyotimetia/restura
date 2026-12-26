'use client';

import {
  ChevronDown,
  ChevronRight,
  Download,
  FileUp,
  Loader2,
  type LucideIcon,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { ShowMore } from '@/components/shared/ShowMore';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Floater, TextField } from '@/components/ui/spatial';
import { getRootTypes, getTypeByName, getTypesByKind } from '../lib/introspection';
import type { GraphQLSchema, GraphQLTypeKind, GraphQLTypeRef } from '../types';
import { formatTypeRef } from '../types';

/** A field (object/interface) or input field (input object) row. */
interface Member {
  name: string;
  type: GraphQLTypeRef;
  isDeprecated?: boolean;
  deprecationReason?: string | null;
}

/** Fields of an output type, or input fields of an input object. */
function getMembers(schema: GraphQLSchema, typeName: string): Member[] {
  const type = getTypeByName(schema, typeName);
  if (!type) return [];
  return type.kind === 'INPUT_OBJECT' ? (type.inputFields ?? []) : (type.fields ?? []);
}

function MemberName({ member }: { member: Member }) {
  const deprecated = member.isDeprecated === true;
  return (
    <span
      className={`font-mono text-sp-11 truncate ${deprecated ? 'text-sp-dim line-through' : 'text-sp-text'}`}
      title={
        deprecated
          ? member.deprecationReason
            ? `Deprecated: ${member.deprecationReason}`
            : 'Deprecated'
          : undefined
      }
    >
      {member.name}
    </span>
  );
}

interface SchemaExplorerProps {
  schema: GraphQLSchema | null;
  onFieldSelect?: (field: string) => void;
  onRefresh?: () => void;
  /** Opens the Load schema dialog (SDL / introspection JSON). */
  onImport?: () => void;
  /** Drops the request's imported schema (falls back to introspection). */
  onClearImported?: () => void;
  /** Saves the schema as an SDL file. */
  onDownload?: () => void;
  loading?: boolean;
  /**
   * Provenance of the request's imported schema (e.g. "From api.graphqls").
   * Set only when the schema shown was imported by hand.
   */
  importedFrom?: string | undefined;
  /** Why the last introspection failed (shown instead of the generic empty state). */
  error?: string | undefined;
}

/** The keyword each kind is declared with in SDL. */
type Kind = 'type' | 'interface' | 'input' | 'enum' | 'scalar';

interface Row {
  name: string;
  kind: Kind;
  /** Quiet text on the right: the operation a root type serves, a directive, or the kind. */
  note: string;
  noteTitle?: string;
}

/** Types shown before "Show more". */
const TYPE_LIMIT = 100;

function HeaderAction({
  icon: Icon,
  label,
  onClick,
  busy = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClick}
      disabled={busy}
      className="h-6 w-6 p-0 text-sp-muted hover:text-sp-text"
      aria-label={label}
      title={label}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
    </Button>
  );
}

export default function SchemaExplorer({
  schema,
  onFieldSelect,
  onRefresh,
  onImport,
  onClearImported,
  onDownload,
  loading = false,
  importedFrom,
  error,
}: SchemaExplorerProps) {
  const imported = importedFrom !== undefined;
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedTypes, setExpandedTypes] = useState<Set<string>>(new Set());

  const filterBySearch = (name: string) => {
    if (!searchQuery) return true;
    return name.toLowerCase().includes(searchQuery.toLowerCase());
  };

  const sections = useMemo(() => {
    if (!schema) return null;
    const roots = getRootTypes(schema);
    const rootNames = new Set(
      [roots.query, roots.mutation, roots.subscription].filter((n): n is string => Boolean(n))
    );

    const rows: Row[] = [];
    for (const operation of ['query', 'mutation', 'subscription'] as const) {
      const name = roots[operation];
      if (name) rows.push({ name, kind: 'type', note: operation });
    }

    const pushKind = (typeKind: GraphQLTypeKind, kind: Kind) => {
      for (const t of getTypesByKind(schema, typeKind)) {
        if (!t.name || rootNames.has(t.name)) continue;
        rows.push({
          name: t.name,
          kind,
          // Only input objects are `@oneOf` and only scalars `@specifiedBy`, so
          // the directive says the kind too.
          ...(t.isOneOf
            ? { note: '@oneOf', noteTitle: 'Exactly one field must be provided' }
            : t.specifiedByURL
              ? { note: '@specifiedBy', noteTitle: t.specifiedByURL }
              : { note: kind }),
        });
      }
    };

    pushKind('OBJECT', 'type');
    pushKind('INTERFACE', 'interface');
    pushKind('INPUT_OBJECT', 'input');
    pushKind('ENUM', 'enum');
    pushKind('SCALAR', 'scalar');

    return rows;
  }, [schema]);

  const matches =
    schema && sections
      ? sections.filter(
          (row) =>
            filterBySearch(row.name) ||
            getMembers(schema, row.name).some((field) => filterBySearch(field.name))
        )
      : [];

  const toggleType = (typeName: string) => {
    setExpandedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(typeName)) next.delete(typeName);
      else next.add(typeName);
      return next;
    });
  };

  return (
    <Floater
      radius="panel"
      elevation="float"
      className="w-64 max-sm:w-full max-sm:h-64 shrink-0 flex flex-col overflow-hidden"
    >
      <div className="flex items-center px-3 h-10 border-b border-sp-line shrink-0">
        <span className="text-sp-13 font-medium text-sp-text">Schema</span>
        {schema && (
          <div className="ml-auto flex items-center gap-0.5">
            {onDownload && (
              <HeaderAction icon={Download} label="Download schema" onClick={onDownload} />
            )}
            {onImport && <HeaderAction icon={FileUp} label="Load schema file" onClick={onImport} />}
            {onRefresh && (
              <HeaderAction
                icon={RefreshCw}
                label="Refresh schema"
                onClick={onRefresh}
                busy={loading}
              />
            )}
          </div>
        )}
      </div>

      {imported && (
        <div className="flex items-center gap-2 px-3 pt-2 shrink-0 text-sp-11 text-sp-muted">
          <span className="truncate" title={importedFrom}>
            {importedFrom}
          </span>
          {onClearImported && (
            <button
              type="button"
              onClick={onClearImported}
              className="ml-auto shrink-0 rounded-sp-chip px-1 font-medium text-sp-text hover:bg-sp-hover"
            >
              Remove schema
            </button>
          )}
        </div>
      )}

      {schema && (
        <div className="px-2 pt-2 shrink-0">
          <TextField
            size="sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter types and fields"
            aria-label="Filter schema types"
            leadingIcon={<Search className="h-3 w-3" />}
            className="w-full"
          />
        </div>
      )}

      {/* Empty state */}
      {!schema && (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-4 py-8 text-center text-sp-12">
          {loading ? (
            <p className="text-sp-muted">Loading schema…</p>
          ) : error ? (
            <div role="alert" className="flex flex-col gap-1.5">
              <p className="font-medium text-destructive">Introspection failed</p>
              <p className="text-sp-muted break-words">{error}</p>
            </div>
          ) : (
            <p className="text-sp-muted">No schema loaded.</p>
          )}
          {!loading && (
            <div className="flex flex-wrap justify-center gap-1.5">
              {onRefresh && (
                <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
                  {error ? 'Retry' : 'Introspect schema'}
                </Button>
              )}
              {onImport && (
                <Button type="button" variant="outline" size="sm" onClick={onImport}>
                  Load schema file
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Types list */}
      {schema && (
        <ScrollArea className="flex-1 min-h-0">
          <div className="w-63.5 max-sm:w-full px-2 py-2 flex flex-col gap-0.5">
            {matches.length === 0 && (
              <p className="px-1.5 py-1 text-sp-12 text-sp-muted">No types match the filter.</p>
            )}
            <ShowMore key={searchQuery} items={matches} limit={TYPE_LIMIT}>
              {(row) => {
                const fields = getMembers(schema, row.name);
                const selectable = row.kind !== 'input';
                const filteredFields = fields.filter((f) =>
                  searchQuery ? filterBySearch(f.name) || filterBySearch(row.name) : true
                );
                const isExpanded =
                  expandedTypes.has(row.name) ||
                  (searchQuery.length > 0 && filteredFields.length > 0);
                const hasFields = fields.length > 0;

                return (
                  <div key={row.name} className="flex flex-col">
                    <button
                      type="button"
                      onClick={() => toggleType(row.name)}
                      disabled={!hasFields}
                      {...(hasFields ? { 'aria-expanded': isExpanded } : {})}
                      className="flex items-center gap-1.5 w-full text-left px-1.5 h-7 rounded-sp-btn enabled:hover:bg-sp-hover transition-colors"
                    >
                      {hasFields ? (
                        isExpanded ? (
                          <ChevronDown className="h-3 w-3 text-sp-dim shrink-0" />
                        ) : (
                          <ChevronRight className="h-3 w-3 text-sp-dim shrink-0" />
                        )
                      ) : (
                        <span className="w-3 shrink-0" />
                      )}
                      <span className="font-mono text-sp-12 text-sp-text truncate">{row.name}</span>
                      <span
                        className="ml-auto min-w-0 shrink-[99] truncate text-sp-11 text-sp-dim"
                        title={row.noteTitle}
                      >
                        {row.note}
                      </span>
                    </button>

                    {isExpanded && hasFields && (
                      <div className="ml-5 flex flex-col gap-0.5 mt-0.5 mb-1">
                        {filteredFields.map((field) =>
                          selectable ? (
                            <button
                              key={field.name}
                              type="button"
                              onClick={() => onFieldSelect?.(field.name)}
                              className="flex items-center justify-between gap-2 w-full text-left px-1.5 h-6 rounded-sp-chip hover:bg-sp-hover transition-colors"
                            >
                              <MemberName member={field} />
                              <span className="font-mono text-sp-11 text-sp-dim truncate">
                                {formatTypeRef(field.type)}
                              </span>
                            </button>
                          ) : (
                            // Input fields can't be selected into a query.
                            <div
                              key={field.name}
                              className="flex items-center justify-between gap-2 w-full px-1.5 h-6"
                            >
                              <MemberName member={field} />
                              <span className="font-mono text-sp-11 text-sp-dim truncate">
                                {formatTypeRef(field.type)}
                              </span>
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </div>
                );
              }}
            </ShowMore>
          </div>
        </ScrollArea>
      )}
    </Floater>
  );
}
