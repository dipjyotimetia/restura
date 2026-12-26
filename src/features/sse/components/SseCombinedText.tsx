import { Floater } from '@/components/ui/spatial';

/** The text a token-by-token stream has sent so far, in one piece beside the log. */
export function SseCombinedText({ text }: { text: string }) {
  return (
    <Floater
      role="region"
      aria-label="Combined text"
      radius="panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <h3 className="shrink-0 px-3 pb-1 pt-2.5 sp-label">Combined text</h3>
      <div
        className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap px-3 pb-3 font-mono text-sp-12 text-sp-text [overflow-wrap:anywhere]"
        aria-live="polite"
        aria-atomic="false"
      >
        {text}
      </div>
    </Floater>
  );
}

export default SseCombinedText;
