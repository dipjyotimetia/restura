import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import type { FormatMeta, ImportType } from './import-dialog-data';

const PLACEHOLDERS: Partial<Record<ImportType, string>> = {
  bruno: 'Paste .bru file contents…',
  http: 'Paste .http file contents…',
  curl: 'Paste one cURL command…',
  har: 'Paste HAR JSON…',
};

interface ImportPasteAreaProps {
  format: FormatMeta;
  /** Stage the pasted text for review; resolves to whether it could be read. */
  onPreview: (text: string) => Promise<boolean>;
}

/** "Paste the file contents instead": folded away until asked for. */
export function ImportPasteArea({ format, onPreview }: ImportPasteAreaProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');

  const preview = async () => {
    if (!text.trim() || !(await onPreview(text))) return;
    setText('');
    setOpen(false);
  };

  return (
    <>
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide paste area' : 'Paste the file contents instead'}
      </Button>
      {open && (
        <div className="basis-full space-y-2">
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
          <Button variant="outline" onClick={() => void preview()} disabled={!text.trim()}>
            Preview pasted {format.name}
          </Button>
        </div>
      )}
    </>
  );
}
