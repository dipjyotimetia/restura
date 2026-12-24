import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export interface DeviceCodeInfo {
  userCode: string;
  verificationUri: string;
}

/** The authorization server names this URL: only a web page may become a link. */
function isWebUrl(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy to the clipboard');
    }
  };
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={() => void copy()}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
    </Button>
  );
}

/** What the user has to do elsewhere while the device-code flow polls for its token. */
export function DeviceCodeNotice({
  info,
  onCancel,
}: {
  info: DeviceCodeInfo;
  onCancel: () => void;
}) {
  return (
    <div className="p-3 rounded-sp-card bg-warning/10 border border-warning/20 text-xs space-y-1">
      <p className="font-medium">Device authorization required</p>
      <div className="flex flex-wrap items-center gap-1">
        <span>Go to</span>
        {isWebUrl(info.verificationUri) ? (
          <a
            href={info.verificationUri}
            target="_blank"
            rel="noopener noreferrer"
            className="min-w-0 break-all font-mono text-primary underline underline-offset-2"
          >
            {info.verificationUri}
          </a>
        ) : (
          <span className="min-w-0 break-all font-mono text-primary">{info.verificationUri}</span>
        )}
        <CopyButton value={info.verificationUri} label="Copy address" />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <span>Enter code:</span>
        <span className="font-mono font-bold text-primary">{info.userCode}</span>
        <CopyButton value={info.userCode} label="Copy code" />
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground">Waiting for authorization...</p>
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
