const ACTION =
  'shrink-0 rounded-sp-chip px-1 font-medium text-sp-text hover:bg-sp-hover disabled:opacity-50';

/**
 * One line above the query editor when no schema is available: why
 * autocomplete is off, and the two ways to fix it.
 */
export function GraphQLSchemaHint({
  failed,
  loading,
  canIntrospect,
  onShowDetails,
  onIntrospect,
  onLoadFile,
}: {
  /** The last introspection failed (vs. never ran). */
  failed: boolean;
  /** Introspection is running; the line stays so the editor does not move. */
  loading: boolean;
  canIntrospect: boolean;
  onShowDetails: () => void;
  onIntrospect: () => void;
  onLoadFile: () => void;
}) {
  return (
    <div
      role="status"
      className="flex h-8 shrink-0 items-center gap-2 bg-sp-surface-lo px-3 text-sp-11 text-sp-muted"
    >
      <span className="truncate">
        {loading
          ? 'Loading the schema…'
          : failed
            ? 'Introspection failed, so autocomplete is off.'
            : 'No schema, so autocomplete is off.'}
      </span>
      {failed && !loading && (
        <button type="button" onClick={onShowDetails} className={ACTION}>
          Details
        </button>
      )}
      <button
        type="button"
        onClick={onIntrospect}
        disabled={!canIntrospect || loading}
        className={`ml-auto ${ACTION}`}
      >
        Introspect schema
      </button>
      <button type="button" onClick={onLoadFile} className={ACTION}>
        Load schema file
      </button>
    </div>
  );
}
