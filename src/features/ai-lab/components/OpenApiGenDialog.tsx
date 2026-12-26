import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { wholeNumber } from '@/hooks/useNumberDraft';
import { completeLlm, specFor } from '../lib/llmClient';
import { buildModelOptions } from '../lib/modelOptions';
import {
  buildGenMessages,
  DATASET_TOOL,
  parseGeneratedCases,
  summarizeOpenApi,
} from '../lib/openapiTestGen';
import { plural } from '../lib/plural';
import { useAiLabStore } from '../store/useAiLabStore';

/** Generate an eval dataset from an OpenAPI spec via a model (structured output). */
export function OpenApiGenDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (datasetId: string) => void;
}) {
  const providers = useAiLabStore((s) => s.providers);
  const upsertDataset = useAiLabStore((s) => s.upsertDataset);

  const [specText, setSpecText] = useState('');
  const [count, setCount] = useState(8);
  const [instructions, setInstructions] = useState('');
  const [modelKey, setModelKey] = useState('');
  const [busy, setBusy] = useState(false);
  // completeLlm (the non-streaming IPC call) has no cancellation — closing the
  // dialog can't stop the in-flight request. Each close (Cancel, Esc, X) moves
  // this on, so a result from before it is dropped, also once the dialog is
  // open again.
  const openingRef = useRef(0);
  const changeOpen = (next: boolean) => {
    if (!next) openingRef.current += 1;
    onOpenChange(next);
  };

  const modelOptions = useMemo(() => buildModelOptions(providers), [providers]);

  const generate = async () => {
    let spec: unknown;
    try {
      spec = JSON.parse(specText);
    } catch {
      toast.error('The spec must be valid JSON. YAML is not supported here.');
      return;
    }
    const chosen = modelOptions.find((m) => m.key === modelKey);
    if (!chosen) {
      toast.error('Pick a model to generate with.');
      return;
    }
    const opening = openingRef.current;
    setBusy(true);
    try {
      const summary = summarizeOpenApi(spec);
      const messages = buildGenMessages({
        summary,
        count,
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      });
      const completion = await completeLlm(
        specFor(chosen.cfg, chosen.model, messages, {
          tools: [DATASET_TOOL],
          maxOutputTokens: 4096,
        })
      );
      if (openingRef.current !== opening) return;
      if (!completion.ok) {
        toast.error(`Generation failed: ${completion.error?.message ?? 'unknown error'}`);
        return;
      }
      const cases = parseGeneratedCases(completion).map((c, i) => ({
        id: `${Date.now()}-${i}`,
        ...c,
      }));
      if (cases.length === 0) {
        toast.error('The model returned no usable cases.');
        return;
      }
      const id = upsertDataset({ name: `${summary.title} (generated)`, cases });
      toast.success(`Generated ${plural(cases.length, 'case')}`);
      changeOpen(false);
      onCreated?.(id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Generate dataset from OpenAPI</DialogTitle>
          <DialogDescription>A model writes test cases from the spec.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="openapi-spec" className="sp-label">
              OpenAPI or Swagger spec (JSON)
            </Label>
            <Textarea
              id="openapi-spec"
              value={specText}
              onChange={(e) => setSpecText(e.target.value)}
              rows={10}
              className="font-mono text-sp-13"
              placeholder='{ "openapi": "3.0.0", "info": {…}, "paths": {…} }'
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="openapi-model" className="sp-label">
                Generate with
              </Label>
              <Select value={modelKey} onValueChange={setModelKey}>
                <SelectTrigger id="openapi-model">
                  <SelectValue placeholder="Select a model" />
                </SelectTrigger>
                <SelectContent>
                  {modelOptions.map((m) => (
                    <SelectItem key={m.key} value={m.key}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="openapi-count" className="sp-label">
                Cases
              </Label>
              <DraftNumberInput
                id="openapi-count"
                min={1}
                max={50}
                value={count}
                toSaved={wholeNumber(1, 50)}
                onValueChange={setCount}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="openapi-instructions" className="sp-label">
              Extra instructions (optional)
            </Label>
            <Input
              id="openapi-instructions"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Focus on error cases"
            />
          </div>
        </div>
        <DialogFooter className="items-center gap-2">
          {busy && (
            <span className="mr-auto text-sp-11 text-sp-muted">
              The model call can&apos;t be stopped. Closing discards its result.
            </span>
          )}
          <Button size="sm" variant="outline" onClick={() => changeOpen(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void generate()} disabled={busy || !specText.trim()}>
            {busy ? 'Generating…' : 'Generate dataset'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
