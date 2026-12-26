import { type ChangeEvent, type DragEvent, useState } from 'react';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import type { FormatMeta } from './import-dialog-data';

interface FormatCardProps {
  format: FormatMeta;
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
        'h-9 rounded-sp-btn border px-3 text-left text-sp-13 font-medium text-sp-text transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
        active ? 'border-sp-accent bg-sp-active' : 'border-sp-line bg-sp-surface hover:bg-sp-hover'
      )}
    >
      <span className="block truncate">{format.name}</span>
    </button>
  );
}

interface DropZoneProps {
  format: FormatMeta;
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
        'rounded-sp-card border border-dashed transition-colors',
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
        className="flex cursor-pointer flex-wrap items-center gap-3 p-4"
      >
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-sp-13 font-medium text-sp-text">
            {isDragging ? `Release to import ${format.name}` : `Drop your ${format.name} file here`}
          </p>
          <code className="font-mono text-sp-12 text-sp-muted">
            {format.accept.replaceAll(',', ', ')}
          </code>
        </div>
        <span className={cn(buttonVariants({ variant: 'outline' }), 'pointer-events-none')}>
          Choose file
        </span>
      </label>
    </div>
  );
}
