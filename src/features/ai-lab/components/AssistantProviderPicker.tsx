import { MessageSquare } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAiChatStore } from '@/features/ai/store';
import { assistantRefFor } from '../lib/assistantProvider';
import type { ModelOption } from '../lib/modelOptions';

const OWN = '__assistant-own__';

/**
 * Pick which AI Lab model the assistant chats with: providers are set up once,
 * here, and the assistant uses them (all nine kinds). "Assistant settings"
 * hands it back to the providers configured in Settings → AI.
 */
export function AssistantProviderPicker({ options }: { options: ModelOption[] }) {
  const shared = useAiChatStore((s) => s.sharedProvider);
  const setSharedProvider = useAiChatStore((s) => s.setSharedProvider);
  const value = shared ? `${shared.labConfigId}:${shared.model}` : OWN;
  const known = !shared || options.some((o) => o.key === value);
  return (
    <div className="flex items-center gap-2">
      <MessageSquare className="h-3.5 w-3.5 text-sp-muted" aria-hidden="true" />
      <label htmlFor="assistant-provider" className="text-sp-11 text-sp-muted">
        Assistant uses
      </label>
      <Select
        value={value}
        onValueChange={(key) => {
          if (key === OWN) {
            setSharedProvider(null);
            return;
          }
          const option = options.find((o) => o.key === key);
          if (option) setSharedProvider(assistantRefFor(option.cfg, option.model));
        }}
      >
        <SelectTrigger id="assistant-provider" className="h-7 w-[240px] text-sp-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={OWN}>Its own settings (Settings → AI)</SelectItem>
          {!known && shared && (
            <SelectItem value={value}>
              {shared.label} · {shared.model}
            </SelectItem>
          )}
          {options.map((o) => (
            <SelectItem key={o.key} value={o.key}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
