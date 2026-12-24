import { Upload } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/shared/utils';
import type { FormatMeta, ImportType } from './import-dialog-data';

const PLACEHOLDERS: Partial<Record<ImportType, string>> = {
  bruno: 'Paste .bru file contents…',
  http: 'Paste .http file contents…',
  curl: 'Paste one POSIX-shell cURL command…',
  har: 'Paste HAR JSON text…',
};

interface ImportPasteAreaProps {
  format: FormatMeta;
  /** Stage the pasted text for review; resolves to whether it could be read. */
  onPreview: (text: string) => Promise<boolean>;
}

/** "Or paste the file contents instead": folded away until asked for. */
export function ImportPasteArea({ format, onPreview }: ImportPasteAreaProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');

  const preview = async () => {
    if (!text.trim() || !(await onPreview(text))) return;
    setText('');
    setOpen(false);
  };

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-sp-12 text-sp-muted hover:text-sp-text transition-colors underline underline-offset-2"
      >
        {open ? 'Hide paste area' : 'Or paste the file contents instead'}
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={PLACEHOLDERS[format.id] ?? `Paste ${format.name} JSON or YAML…`}
            aria-label="Paste import content"
            spellCheck={false}
            className={cn(
              'w-full h-36 p-3 rounded-sp-btn resize-y',
              'bg-sp-surface-lo border border-sp-line text-sp-text text-sp-12 font-mono',
              'placeholder:text-sp-muted/70',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          />
          <button
            type="button"
            onClick={() => void preview()}
            disabled={!text.trim()}
            className={cn(
              'inline-flex items-center gap-1.5 h-8 px-4 rounded-sp-btn',
              'bg-sp-surface border border-sp-line-strong text-sp-text text-sp-12 font-medium',
              'hover:bg-sp-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            <Upload size={12} aria-hidden="true" />
            Preview pasted {format.name}
          </button>
        </div>
      )}
    </div>
  );
}
