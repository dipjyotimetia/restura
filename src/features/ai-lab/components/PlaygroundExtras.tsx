import type { ChatAttachment } from '@shared/protocol/ai/types';
import { FileText, Image as ImageIcon, Paperclip, Send, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { occurrenceKeys } from '@/lib/shared/occurrenceKeys';
import type { LlmChatMessage } from '../lib/llmClient';
import { MAX_ATTACHMENTS, readAttachment } from '../lib/playgroundConversation';

const TEMPERATURE_HELP =
  'Leave empty for the provider default. Current Claude and OpenAI reasoning models reject a temperature; the provider error says so.';

/** Temperature and the tool definitions offered to every model. */
export function SamplingAndTools({
  temperatureText,
  onTemperatureText,
  temperatureError,
  toolsText,
  onToolsText,
  toolsError,
}: {
  temperatureText: string;
  onTemperatureText: (text: string) => void;
  temperatureError: string | null;
  toolsText: string;
  onToolsText: (text: string) => void;
  toolsError: string | null;
}) {
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="playground-temperature" className="sp-label">
          Temperature (optional)
        </Label>
        <Input
          id="playground-temperature"
          type="number"
          min={0}
          max={2}
          step={0.1}
          className="w-40"
          placeholder="provider default"
          value={temperatureText}
          onChange={(e) => onTemperatureText(e.target.value)}
          aria-invalid={!!temperatureError}
        />
        <p className={`text-sp-11 ${temperatureError ? 'text-destructive' : 'text-sp-dim'}`}>
          {temperatureError ?? TEMPERATURE_HELP}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="playground-tools" className="sp-label">
          Tools (optional JSON array)
        </Label>
        <Textarea
          id="playground-tools"
          value={toolsText}
          onChange={(e) => onToolsText(e.target.value)}
          rows={3}
          className="font-mono text-sp-12"
          placeholder='[{"name":"get_weather","description":"…","inputSchema":{"type":"object","properties":{}}}]'
          aria-invalid={!!toolsError}
        />
        <p className={`text-sp-11 ${toolsError ? 'text-destructive' : 'text-sp-dim'}`}>
          {toolsError ??
            'Models see these tools and may call them. Nothing runs: answer a call with a follow-up, which is sent as the tool result.'}
        </p>
      </div>
    </>
  );
}

/** Images and PDFs to send with the next user turn. */
export function AttachmentPicker({
  attachments,
  onChange,
  label = 'Attach image or PDF',
}: {
  attachments: ChatAttachment[];
  onChange: (next: ChatAttachment[]) => void;
  label?: string;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const add = async (files: FileList | null) => {
    if (!files) return;
    const next = [...attachments];
    for (const file of Array.from(files)) {
      if (next.length >= MAX_ATTACHMENTS) {
        toast.error(`At most ${MAX_ATTACHMENTS} attachments per message.`);
        break;
      }
      const { attachment, error } = await readAttachment(file);
      if (error) toast.error(error);
      if (attachment) next.push(attachment);
    }
    onChange(next);
    if (inputRef.current) inputRef.current.value = '';
  };
  return (
    <div className="space-y-1.5">
      <input
        id={inputId}
        ref={inputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/gif,image/webp,application/pdf"
        className="sr-only"
        onChange={(e) => void add(e.target.files)}
      />
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={attachments.length >= MAX_ATTACHMENTS}
      >
        <Paperclip className="h-3.5 w-3.5" /> {label}
      </Button>
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Attachments">
          {occurrenceKeys(attachments, (file) => `${file.name}:${file.data.length}`).map(
            ([key, file], index) => (
              <li
                key={key}
                className="inline-flex items-center gap-1 rounded-sp-btn border border-sp-line px-1.5 py-0.5 text-sp-11 text-sp-text"
              >
                {file.kind === 'image' ? (
                  <ImageIcon className="h-3 w-3" aria-hidden />
                ) : (
                  <FileText className="h-3 w-3" aria-hidden />
                )}
                <span className="max-w-[10rem] truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  className="text-sp-muted hover:text-sp-text"
                  onClick={() => onChange(attachments.filter((_, i) => i !== index))}
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            )
          )}
        </ul>
      )}
    </div>
  );
}

const models = (n: number) => `${n} ${n === 1 ? 'model' : 'models'}`;

/** What the composer sends: a tool result to models that called a tool, a user turn to the rest. */
export function followUpLabel(toolCallers: number, modelCount: number): string {
  if (toolCallers === 0) return `Follow-up to ${models(modelCount)}`;
  if (toolCallers >= modelCount) return `Tool result to ${models(modelCount)}`;
  return `Tool result to ${models(toolCallers)}, follow-up to ${models(modelCount - toolCallers)}`;
}

/** The next message to every model that answered: a user turn, or a tool result. */
export function FollowUpComposer({
  toolCallers,
  modelCount,
  onSend,
}: {
  /** Models whose last answer called a tool: they get the text as the tool's result. */
  toolCallers: number;
  modelCount: number;
  onSend: (text: string, attachments: ChatAttachment[]) => void;
}) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const send = () => {
    if (!text.trim() && attachments.length === 0) return;
    onSend(text, attachments);
    setText('');
    setAttachments([]);
  };
  return (
    <div className="mt-3 space-y-2 rounded-sp-card border border-sp-line bg-sp-surface p-3">
      <Label htmlFor="playground-follow-up" className="sp-label">
        {followUpLabel(toolCallers, modelCount)}
      </Label>
      <Textarea
        id="playground-follow-up"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder={
          toolCallers > 0
            ? 'Sent as the result of each tool call, e.g. {"temperature": 21}'
            : 'Ask a follow-up; each model sees its own earlier answers'
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            // Keep the page-wide Cmd/Ctrl+Enter (run from the opening prompt) out of it.
            e.stopPropagation();
            send();
          }
        }}
      />
      <div className="flex items-start justify-between gap-2">
        {toolCallers > 0 ? (
          <span />
        ) : (
          <AttachmentPicker attachments={attachments} onChange={setAttachments} label="Attach" />
        )}
        <Button
          size="sm"
          onClick={send}
          disabled={!text.trim() && attachments.length === 0}
          title="Cmd/Ctrl+Enter"
        >
          <Send className="h-3.5 w-3.5" /> Send
        </Button>
      </div>
    </div>
  );
}

/** The turns sent to a model for its current answer, collapsed above it. */
export function CellThread({ messages }: { messages: LlmChatMessage[] }) {
  const turns = messages.filter((m) => m.role !== 'system');
  // A first-turn cell has only the prompt: nothing to show above the answer.
  if (!turns.some((m) => m.role === 'assistant')) return null;
  return (
    <details className="mb-2 text-sp-11">
      <summary className="cursor-pointer text-sp-muted">
        Conversation so far ({turns.length})
      </summary>
      <ol className="mt-1 space-y-1">
        {occurrenceKeys(turns, (m) => `${m.role}:${m.toolCallId ?? ''}:${m.content.length}`).map(
          ([key, m]) => (
            <li key={key} className="whitespace-pre-wrap text-sp-text">
              <span className="font-medium text-sp-muted">{turnLabel(m)}: </span>
              {m.content || (m.toolCalls?.length ? toolCallText(m) : '')}
              {m.attachments?.length ? ` [${m.attachments.map((a) => a.name).join(', ')}]` : ''}
            </li>
          )
        )}
      </ol>
    </details>
  );
}

function turnLabel(m: LlmChatMessage): string {
  if (m.role === 'tool') return 'Tool result';
  return m.role === 'user' ? 'You' : 'Model';
}

export function toolCallText(m: Pick<LlmChatMessage, 'toolCalls'>): string {
  return (m.toolCalls ?? []).map((call) => `called ${call.name}(${call.input})`).join('\n');
}
