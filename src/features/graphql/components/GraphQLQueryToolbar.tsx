import { Download, FileUp, Wand2 } from 'lucide-react';

const CHIP =
  'inline-flex items-center gap-1 h-6 px-2 rounded-sp-chip text-sp-11 font-medium text-sp-muted hover:text-sp-text hover:bg-sp-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

/** Query tab actions: Prettify, Load schema, SDL download, size. Code generation lives in the target bar. */
export function GraphQLQueryToolbar({
  queryBytes,
  canPrettify,
  canDownloadSDL,
  onPrettify,
  onLoadSchema,
  onDownloadSDL,
}: {
  queryBytes: number;
  canPrettify: boolean;
  canDownloadSDL: boolean;
  onPrettify: () => void;
  onLoadSchema: () => void;
  onDownloadSDL: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={onPrettify}
        disabled={!canPrettify}
        title="Prettify query"
        className={CHIP}
      >
        <Wand2 className="h-3 w-3" />
        <span className="@max-[600px]:sr-only">Prettify</span>
      </button>
      <button
        type="button"
        onClick={onLoadSchema}
        aria-label="Load schema"
        title="Load schema from an SDL file, pasted SDL or introspection JSON"
        className={CHIP}
      >
        <FileUp className="h-3 w-3" />
        <span className="@max-[600px]:sr-only">Load</span>
      </button>
      <button
        type="button"
        onClick={onDownloadSDL}
        disabled={!canDownloadSDL}
        title="Download schema as SDL"
        className={CHIP}
      >
        <Download className="h-3 w-3" />
        <span className="@max-[600px]:sr-only">SDL</span>
      </button>
      <span className="font-mono text-sp-10 text-sp-dim tabular-nums">{queryBytes} B</span>
    </div>
  );
}
