'use client';

import { Upload } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { GraphQLImportedSchema } from '@/types';
import {
  MAX_SCHEMA_SOURCE_BYTES,
  parseSchemaSource,
  SCHEMA_TOO_LARGE_ERROR,
} from '../lib/schemaImport';

interface LoadSchemaDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLoad: (schema: GraphQLImportedSchema, typeCount: number) => void;
}

const ACCEPT = '.graphql,.graphqls,.gql,.json,application/json,application/graphql';

/**
 * Load a GraphQL schema by hand — for endpoints with introspection disabled.
 * Accepts an SDL file (.graphql/.graphqls/.gql), pasted SDL, or an
 * introspection JSON result (file or paste).
 */
export function LoadSchemaDialog({ open, onOpenChange, onLoad }: LoadSchemaDialogProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInputId = useId();

  const reset = () => {
    setText('');
    setError(null);
  };

  const tryLoad = (source: string, fileName?: string) => {
    const parsed = parseSchemaSource(source, { fileName });
    if (!parsed.ok) {
      setError(fileName ? `${fileName}: ${parsed.error}` : parsed.error);
      return;
    }
    onLoad(parsed.schema, parsed.typeCount);
    reset();
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    // Refuse before reading: file.text() would pull the whole file into memory.
    if (file.size > MAX_SCHEMA_SOURCE_BYTES) {
      setError(`${file.name}: ${SCHEMA_TOO_LARGE_ERROR}`);
      return;
    }
    try {
      tryLoad(await file.text(), file.name);
    } catch (err) {
      setError(`Could not read ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Load GraphQL schema</DialogTitle>
          <DialogDescription>
            Choose or paste an SDL file or an introspection JSON result. It is saved with this
            request.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div>
            <label
              htmlFor={fileInputId}
              title=".graphql, .graphqls, .gql or .json"
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-sp-btn border border-sp-line text-sp-12 font-medium text-sp-text cursor-pointer hover:bg-sp-hover"
            >
              <Upload className="h-3.5 w-3.5" />
              Choose schema file
            </label>
            <input
              id={fileInputId}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void handleFile(file);
              }}
            />
          </div>

          <Textarea
            aria-label="Schema source (SDL or introspection JSON)"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            placeholder={'type Query {\n  hello: String\n}'}
            spellCheck={false}
            className="font-mono text-sp-12 min-h-[220px]"
          />

          {error && (
            <p role="alert" className="whitespace-pre-wrap break-words text-sp-12 text-danger">
              {error}
            </p>
          )}
        </div>

        <DialogFooter className="items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => tryLoad(text)} disabled={!text.trim()}>
            Load schema
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
