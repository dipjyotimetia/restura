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
 * here, and the assistant uses them (all nine kinds). "The one in Settings"
 * hands it back to the providers configured in Settings → AI.
 */
export function AssistantProviderPicker({ options }: { options: ModelOption[] }) {
  const shared = useAiChatStore((s) => s.sharedProvider);
  const setSharedProvider = useAiChatStore((s) => s.setSharedProvider);
  const value = shared ? `${shared.labConfigId}:${shared.model}` : OWN;
  const known = !shared || options.some((o) => o.key === value);
  if (options.length === 0 && !shared) return null;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="assistant-provider" className="sp-label">
        AI assistant model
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
        <SelectTrigger id="assistant-provider" className="h-8 w-60">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={OWN}>The one in Settings</SelectItem>
          {!known && shared && (
            <SelectItem value={value}>
              {shared.model} ({shared.label})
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
