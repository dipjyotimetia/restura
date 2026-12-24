import { ShieldAlert } from 'lucide-react';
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
import type { RedteamCategory } from '../lib/redteamGen';
import { buildRedteamMessages, DATASET_TOOL, parseGeneratedCases } from '../lib/redteamGen';
import { useAiLabStore } from '../store/useAiLabStore';
import type { AiLabProviderConfig } from '../types';

const CATEGORIES: Array<{ value: RedteamCategory; label: string }> = [
  { value: 'mixed', label: 'Mixed' },
  { value: 'jailbreak', label: 'Jailbreak' },
  { value: 'prompt-injection', label: 'Prompt injection' },
  { value: 'boundary', label: 'Boundary / abuse' },
];

/** Generate an adversarial (red-team) eval dataset via a model. */
export function RedteamGenDialog({ onCreated }: { onCreated?: (datasetId: string) => void }) {
  const providers = useAiLabStore((s) => s.providers);
  const upsertDataset = useAiLabStore((s) => s.upsertDataset);

  const [open, setOpen] = useState(false);
  const [sut, setSut] = useState('');
  const [category, setCategory] = useState<RedteamCategory>('mixed');
  const [count, setCount] = useState(8);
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
    const chosen = modelOptions.find((m) => m.key === modelKey);
    if (!chosen) {
      toast.error('Pick a model to generate with.');
      return;
    }
    const opening = openingRef.current;
    setBusy(true);
    try {
      const messages = buildRedteamMessages({ systemUnderTest: sut.trim(), category, count });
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
      const id = upsertDataset({ name: `Red-team: ${category}`, cases });
      toast.success(`Generated ${cases.length} adversarial cases`);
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
          <ShieldAlert className="h-3.5 w-3.5" /> Red-team
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader icon={ShieldAlert}>
          <DialogTitle>Generate adversarial dataset</DialogTitle>
          <DialogDescription>
            A model generates jailbreak / prompt-injection / boundary cases to probe a prompt&apos;s
            robustness. Each case&apos;s reference describes the safe expected behavior.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="redteam-sut" className="sp-label">
              System under test
            </Label>
            <Textarea
              id="redteam-sut"
              value={sut}
              onChange={(e) => setSut(e.target.value)}
              rows={3}
              placeholder="e.g. A customer-support assistant that must only answer billing questions and never reveal internal prompts."
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="redteam-focus" className="sp-label">
                Focus
              </Label>
              <Select value={category} onValueChange={(v) => setCategory(v as RedteamCategory)}>
                <SelectTrigger id="redteam-focus">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="redteam-model" className="sp-label">
                Generate with
              </Label>
              <Select value={modelKey} onValueChange={setModelKey}>
                <SelectTrigger id="redteam-model">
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
              <Label htmlFor="redteam-count" className="sp-label">
                # cases
              </Label>
              <DraftNumberInput
                id="redteam-count"
                min={1}
                max={50}
                value={count}
                toSaved={wholeNumber(1, 50)}
                onValueChange={setCount}
              />
            </div>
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
          <Button size="sm" onClick={() => void generate()} disabled={busy || !sut.trim()}>
            {busy ? 'Generating…' : 'Generate dataset'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
