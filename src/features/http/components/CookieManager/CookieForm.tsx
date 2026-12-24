import { ArrowLeft, Eye, EyeOff } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/spatial';
import { Switch } from '@/components/ui/switch';
import {
  blankDraft,
  type CookieDraft,
  type CookieField,
  checkDraft,
  draftFromLine,
  draftOf,
} from '@/features/http/lib/cookieForm';
import { type CookieItem, sameIdentity } from '@/features/http/lib/cookieJar';
import { useCookieStore } from '@/features/http/store/useCookieStore';

const FIELDS: readonly CookieField[] = ['key', 'value', 'domain', 'path', 'expires'];

interface FieldProps {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
  children: ReactNode;
}

function Field({ id, label, error, hint, children }: FieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-sp-12 text-sp-text">
        {label}
      </Label>
      {children}
      {(error || hint) && (
        <p
          id={`${id}-note`}
          className={error ? 'text-sp-11 text-danger' : 'text-sp-11 text-sp-muted'}
        >
          {error || hint}
        </p>
      )}
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <Label htmlFor={id} className="text-sp-12 text-sp-text">
          {label}
        </Label>
        <p id={`${id}-hint`} className="text-sp-11 text-sp-muted">
          {hint}
        </p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        aria-describedby={`${id}-hint`}
      />
    </div>
  );
}

interface CookieFormProps {
  /** The cookie to edit; absent when adding one. */
  original?: CookieItem;
  /** Domain a new cookie starts with. */
  domain: string;
  onSave: (cookie: CookieItem, replaced: CookieItem | undefined) => void;
  onCancel: () => void;
}

export function CookieForm({ original, domain, onSave, onCancel }: CookieFormProps) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const jar = useCookieStore((s) => s.cookies);
  const [draft, setDraft] = useState(() =>
    original ? draftOf(original, Date.now()) : blankDraft(domain, Date.now())
  );
  const [submitted, setSubmitted] = useState(false);
  const [shown, setShown] = useState(!original);
  const [pasteNote, setPasteNote] = useState('');

  const { cookie, errors, hints } = checkDraft(draft, original, Date.now());
  const twin = cookie && jar.find((c) => c.id !== original?.id && sameIdentity(c, cookie));
  const set = (patch: Partial<CookieDraft>) => setDraft({ ...draft, ...patch });
  const fieldId = (field: CookieField) => `${uid}-${field}`;
  const error = (field: CookieField) => (submitted ? errors[field] : undefined);
  const inputProps = (field: CookieField) => ({
    id: fieldId(field),
    'aria-invalid': error(field) !== undefined,
    'aria-describedby': `${fieldId(field)}-note`,
    className: 'h-8 font-mono text-sp-12',
    autoComplete: 'off',
    spellCheck: false,
  });

  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    setSubmitted(true);
    if (cookie) {
      onSave({ ...cookie, id: original?.id ?? uuidv4() }, twin);
      return;
    }
    const first = FIELDS.find((field) => errors[field]);
    if (first)
      formRef.current?.querySelector<HTMLElement>(`#${CSS.escape(fieldId(first))}`)?.focus();
  };

  const pasteLine = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    const read = text.includes('=') ? draftFromLine(text, draft, Date.now()) : undefined;
    if (!read) return;
    event.preventDefault();
    setDraft(read.draft);
    setPasteNote(
      read.ignored.length > 0
        ? `Filled in ${read.draft.key}. Not read from the line: ${read.ignored.join(', ')}.`
        : `Filled in ${read.draft.key} from the pasted line.`
    );
  };

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      noValidate
      aria-label={original ? 'Edit cookie' : 'Add cookie'}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-sp-line px-3 py-2.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back to the cookies"
          onClick={onCancel}
          type="button"
        >
          <ArrowLeft aria-hidden />
        </Button>
        <h2 className="min-w-0 truncate text-sp-14 font-semibold text-sp-text">
          {original ? `Edit ${original.key}` : 'Add a cookie'}
        </h2>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <Field
          id={fieldId('key')}
          label="Name"
          error={error('key')}
          hint={
            hints.key ?? (pasteNote || 'Paste a whole Set-Cookie line here to fill in the form.')
          }
        >
          <Input
            {...inputProps('key')}
            autoFocus
            value={draft.key}
            onChange={(e) => set({ key: e.target.value })}
            onPaste={pasteLine}
          />
        </Field>
        <Field id={fieldId('value')} label="Value" error={error('value')} hint={hints.value}>
          <div className="relative">
            <Input
              {...inputProps('value')}
              className="h-8 pr-9 font-mono text-sp-12"
              type={shown ? 'text' : 'password'}
              autoComplete={shown ? 'off' : 'new-password'}
              value={draft.value}
              onChange={(e) => set({ value: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute right-0.5 top-0.5 text-sp-muted"
              aria-label={shown ? 'Hide value' : 'Show value'}
              onClick={() => setShown(!shown)}
            >
              {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </Button>
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
          <Field id={fieldId('domain')} label="Domain" error={error('domain')} hint={hints.domain}>
            <Input
              {...inputProps('domain')}
              placeholder="api.example.com"
              value={draft.domain}
              onChange={(e) => {
                const text = e.target.value;
                // `.example.com` is how browsers write "and its subdomains".
                set({ domain: text, ...(text.trim().startsWith('.') && { hostOnly: false }) });
              }}
            />
          </Field>
          <Field id={fieldId('path')} label="Path" error={error('path')}>
            <Input
              {...inputProps('path')}
              placeholder="/"
              value={draft.path}
              onChange={(e) => set({ path: e.target.value })}
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-sp-12 font-medium text-sp-text">Sent to</span>
          <Segmented
            size="sm"
            ariaLabel="Sent to"
            value={draft.hostOnly ? 'host' : 'subdomains'}
            onChange={(scope) => set({ hostOnly: scope === 'host' })}
            options={[
              { value: 'host', label: 'This host only' },
              { value: 'subdomains', label: 'And its subdomains' },
            ]}
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-sp-12 font-medium text-sp-text">Expires</span>
            <Segmented
              size="sm"
              ariaLabel="Expires"
              value={draft.persistent ? 'date' : 'session'}
              onChange={(kind) => set({ persistent: kind === 'date' })}
              options={[
                { value: 'session', label: 'Session' },
                { value: 'date', label: 'On a date' },
              ]}
            />
            {draft.persistent && (
              <Input
                {...inputProps('expires')}
                className="h-8 w-auto text-sp-12"
                aria-label="Expiry date and time"
                type="datetime-local"
                step={1}
                value={draft.expires}
                onChange={(e) => set({ expires: e.target.value })}
              />
            )}
          </div>
          {error('expires') && (
            <p id={`${fieldId('expires')}-note`} className="text-sp-11 text-danger">
              {error('expires')}
            </p>
          )}
        </div>
        <Toggle
          label="Secure"
          hint="Send it over https only."
          checked={draft.secure}
          onChange={(secure) => set({ secure })}
        />
        <Toggle
          label="HttpOnly"
          hint="A note for browsers: page scripts can’t read it. Restura sends it either way."
          checked={draft.httpOnly}
          onChange={(httpOnly) => set({ httpOnly })}
        />
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-sp-line px-5 py-3">
        <p role="status" className="mr-auto min-w-0 flex-1 break-words text-sp-11 text-warning">
          {twin &&
            `${twin.domain} already has a ${twin.key} cookie for ${twin.path}. Saving replaces it.`}
        </p>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save cookie</Button>
      </div>
    </form>
  );
}
