import { Check, Download, Upload } from 'lucide-react';
import { type ChangeEvent, type DragEvent, useState } from 'react';
import { cn } from '@/lib/shared/utils';

export interface ImportFormatMeta {
  id: string;
  name: string;
  tagline: string;
  initials: string;
  color: string;
  accept: string;
}

interface FormatCardProps {
  format: ImportFormatMeta;
  active: boolean;
  onClick: () => void;
}

export function ImportFormatCard({ format, active, onClick }: FormatCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'relative flex items-center gap-2.5 p-3 max-sm:gap-2 max-sm:p-2 rounded-sp-card text-left',
        'border transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
        active
          ? 'border-sp-accent bg-sp-active'
          : 'border-sp-line bg-sp-surface hover:bg-sp-hover hover:border-sp-line-strong'
      )}
    >
      {/* Neutral initials tile: ten brand colours in one grid shout. The format's
          colour stays in the data (ImportFormatMeta.color) but is not painted. */}
      <span
        aria-hidden="true"
        className="flex items-center justify-center size-8 rounded-sp-btn shrink-0 border border-sp-line bg-sp-surface-lo font-mono text-sp-11 font-semibold text-sp-muted"
      >
        {format.initials}
      </span>
      <span className="flex flex-col min-w-0 flex-1">
        <span className="truncate text-sp-13 font-semibold text-sp-text leading-tight">
          {format.name}
        </span>
        <span className="text-sp-11 text-sp-muted leading-tight mt-0.5 truncate">
          {format.tagline}
        </span>
      </span>
      {active && <Check size={14} className="text-sp-accent shrink-0" aria-hidden="true" />}
    </button>
  );
}

interface DropZoneProps {
  format: ImportFormatMeta;
  onFileUpload: (event: ChangeEvent<HTMLInputElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
}

export function ImportDropZone({ format, onFileUpload, onDrop }: DropZoneProps) {
  const [isDragging, setIsDragging] = useState(false);

  return (
    <div
      onDrop={(event) => {
        setIsDragging(false);
        onDrop(event);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setIsDragging(false);
      }}
      className={cn(
        'relative rounded-sp-card border border-dashed px-4 py-3',
        'transition-colors',
        isDragging
          ? 'border-sp-accent bg-sp-active'
          : 'border-sp-line-strong bg-sp-surface-lo hover:bg-sp-hover'
      )}
    >
      <input
        type="file"
        accept={format.accept}
        onChange={onFileUpload}
        aria-label={`Choose ${format.name} file`}
        className="hidden"
        id={`file-upload-${format.id}`}
      />
      <label
        htmlFor={`file-upload-${format.id}`}
        className="relative flex cursor-pointer flex-wrap items-center gap-3"
      >
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full border border-sp-line bg-sp-surface">
          <Download
            size={18}
            className={cn('transition-colors', isDragging ? 'text-sp-accent' : 'text-sp-muted')}
          />
        </div>
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sp-13 font-semibold text-sp-text">
            {isDragging ? `Release to import ${format.name}` : `Drop your ${format.name} file here`}
          </p>
          <p className="text-sp-12 text-sp-muted mt-0.5">
            or click to browse · accepts{' '}
            <code className="font-mono text-sp-11-5 text-sp-text/80">{format.accept}</code>
          </p>
        </div>
        <span
          className={cn(
            'inline-flex items-center gap-1.5 h-control-md px-3 rounded-sp-btn pointer-events-none',
            'bg-sp-surface border border-sp-line-strong text-sp-text text-sp-12 font-medium'
          )}
        >
          <Upload size={12} aria-hidden="true" />
          Choose file
        </span>
      </label>
    </div>
  );
}
