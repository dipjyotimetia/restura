import { Sparkles } from 'lucide-react';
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
  DialogTrigger,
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
import {
  buildGenMessages,
  DATASET_TOOL,
  parseGeneratedCases,
  summarizeOpenApi,
} from '../lib/openapiTestGen';
import { useAiLabStore } from '../store/useAiLabStore';
import type { AiLabProviderConfig } from '../types';

/** Generate an eval dataset from an OpenAPI spec via a model (structured output). */
export function OpenApiGenDialog({ onCreated }: { onCreated?: (datasetId: string) => void }) {
  const providers = useAiLabStore((s) => s.providers);
  const upsertDataset = useAiLabStore((s) => s.upsertDataset);

  const [open, setOpen] = useState(false);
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
    setOpen(next);
  };

  const modelOptions = useMemo(() => {
    const out: Array<{ key: string; cfg: AiLabProviderConfig; model: string; label: string }> = [];
    for (const cfg of Object.values(providers))
      for (const model of cfg.models)
        out.push({
          key: `${cfg.id}:${model}`,
          cfg,
          model,
          label: `${cfg.label} · ${model}`,
        });
    return out;
  }, [providers]);

  const generate = async () => {
    let spec: unknown;
    try {
      spec = JSON.parse(specText);
    } catch {
      toast.error('Spec must be valid JSON (YAML not supported here).');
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
        toast.error('Model returned no usable cases.');
        return;
      }
      const id = upsertDataset({ name: `${summary.title} (generated)`, cases });
      toast.success(`Generated ${cases.length} cases`);
      changeOpen(false);
      onCreated?.(id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="w-full">
          <Sparkles className="h-3.5 w-3.5" /> From OpenAPI
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader icon={Sparkles}>
          <DialogTitle>Generate dataset from OpenAPI</DialogTitle>
          <DialogDescription>
            Paste an OpenAPI/Swagger JSON spec. A model will generate test cases as a new dataset.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Textarea
            aria-label="OpenAPI spec (JSON)"
            value={specText}
            onChange={(e) => setSpecText(e.target.value)}
            rows={10}
            className="font-mono text-sp-13"
            placeholder='{ "openapi": "3.0.0", "info": {...}, "paths": {...} }'
          />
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
                # cases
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
              placeholder="e.g. focus on error cases"
            />
          </div>
        </div>
        <DialogFooter className="items-center gap-2">
          {busy && (
            <span className="mr-auto text-sp-11 text-sp-muted">
              A started generation can&apos;t be cancelled — closing discards its result.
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
