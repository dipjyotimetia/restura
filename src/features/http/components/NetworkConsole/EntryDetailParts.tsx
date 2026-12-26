import { Check, Copy } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { Button } from '@/components/ui/button';
import { detectLanguage, formatBytes, getStatusTextColor } from '@/lib/shared/console-format';
import type { RequestCookie, ResponseCookie } from '@/lib/shared/cookie-parser';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { cn } from '@/lib/shared/utils';
import type { ConsoleEntry, ConsoleFormField } from '@/store/useConsoleStore';

export const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton />
);

export type Headers = Record<string, string | string[]>;

const headerValue = (value: string | string[]) => (Array.isArray(value) ? value.join(', ') : value);

const headersAsText = (headers: Headers) =>
  Object.entries(headers)
    .map(([key, value]) => `${key}: ${headerValue(value)}`)
    .join('\n');

/** The code a server answered with, or that it never answered. */
export function StatusText({ status, text }: { status: number; text?: string }) {
  return (
    <span
      className={cn(
        'min-w-0 truncate text-xs font-medium tabular-nums',
        getStatusTextColor(status)
      )}
    >
      {status || 'Failed'} {text}
    </span>
  );
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`${label} copied`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Failed to copy');
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-5 w-5 text-sp-muted"
      onClick={handleCopy}
      aria-label={`Copy ${label}`}
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
    </Button>
  );
}

/** A titled part of a captured request or response. */
export function EntryPart({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-1.5 text-xs">
      <div className="flex min-h-5 items-center gap-2">
        <h4 className="font-semibold text-foreground">{title}</h4>
        {aside}
      </div>
      {children}
    </section>
  );
}

function PairList({ pairs }: { pairs: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[minmax(120px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-sp-card bg-sp-surface-lo p-3 font-mono">
      {pairs.map(([name, value], index) => (
        <div key={`${name}-${index}`} className="contents">
          <dt className="max-w-60 break-words text-sp-text">{name}</dt>
          <dd className="break-all text-sp-muted">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function HeaderPart({ headers }: { headers: Headers }) {
  const pairs = Object.entries(headers);
  if (pairs.length === 0) return null;
  return (
    <EntryPart
      title="Headers"
      aside={<CopyButton value={headersAsText(headers)} label="Headers" />}
    >
      <PairList pairs={pairs.map(([key, value]) => [key, headerValue(value)] as const)} />
    </EntryPart>
  );
}

/** Cookies sent, parsed from the Cookie request header. */
export function RequestCookiePart({ cookies }: { cookies: RequestCookie[] }) {
  if (cookies.length === 0) return null;
  return (
    <EntryPart title="Cookies">
      <PairList pairs={cookies.map((c) => [c.name, c.value] as const)} />
    </EntryPart>
  );
}

function cookieAttributes(c: ResponseCookie): string[] {
  return [
    ...(c.domain ? [`Domain=${c.domain}`] : []),
    ...(c.path ? [`Path=${c.path}`] : []),
    ...(c.expires ? [`Expires=${c.expires}`] : []),
    ...(c.maxAge !== undefined ? [`Max-Age=${c.maxAge}`] : []),
    ...(c.sameSite ? [`SameSite=${c.sameSite}`] : []),
    ...(c.httpOnly ? ['HttpOnly'] : []),
    ...(c.secure ? ['Secure'] : []),
  ];
}

/** Cookies set, parsed from the response's Set-Cookie headers. */
export function ResponseCookiePart({ cookies }: { cookies: ResponseCookie[] }) {
  if (cookies.length === 0) return null;
  return (
    <EntryPart title="Cookies">
      <PairList
        pairs={cookies.map(
          (c) =>
            [
              c.name,
              <>
                {c.value}
                <span className="flex flex-wrap gap-x-3 text-sp-11 text-sp-dim">
                  {cookieAttributes(c).map((attribute) => (
                    <span key={attribute}>{attribute}</span>
                  ))}
                </span>
              </>,
            ] as const
        )}
      />
    </EntryPart>
  );
}

/** A body as text. Only its first `limit` characters go into the editor. */
export function BodyPart({
  value,
  size,
  headers,
  height,
  limit,
}: {
  value: string;
  /** Bytes received, shown beside the title. */
  size?: number;
  headers?: Headers | undefined;
  height: string;
  limit: number;
}) {
  return (
    <EntryPart
      title="Body"
      aside={
        size !== undefined && (
          <span className="text-sp-11 text-muted-foreground tabular-nums">{formatBytes(size)}</span>
        )
      }
    >
      <CodeEditor
        value={value.substring(0, limit)}
        language={detectLanguage(value, headers)}
        readOnly
        height={height}
        showCopyButton
        minimap={false}
      />
      {value.length > limit && (
        <p className="text-sp-11 text-muted-foreground">
          Showing the first {formatBytes(limit)} of {formatBytes(value.length)}
        </p>
      )}
    </EntryPart>
  );
}

/** The multipart fields of a request. A file shows its name; its bytes are never captured. */
export function FormFieldList({ fields }: { fields: ConsoleFormField[] }) {
  return (
    <PairList
      pairs={fields.map(
        (field) =>
          [
            field.name,
            field.fileName === undefined ? (
              field.value
            ) : (
              <>
                {field.fileName} <span className="font-sans text-sp-dim">file</span>
              </>
            ),
          ] as const
      )}
    />
  );
}

/**
 * The request body parts that are not plain text: multipart fields and the note
 * for a binary upload. Renders nothing for a text body, which gets the editor.
 */
export function StructuredRequestBody({ request }: { request: ConsoleEntry['request'] }) {
  if (request.formData && request.formData.length > 0) {
    return (
      <EntryPart title="Form data">
        <FormFieldList fields={request.formData} />
      </EntryPart>
    );
  }
  if (request.bodyType === 'binary') {
    return (
      <EntryPart title="Body">
        <p className="text-muted-foreground">
          A file was sent. The console doesn't keep file contents.
        </p>
      </EntryPart>
    );
  }
  return null;
}
