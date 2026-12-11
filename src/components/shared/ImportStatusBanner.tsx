import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Floater } from '@/components/ui/spatial';
import type { ImportWarning } from '@/features/collections/lib/importers';
import { describeProtocolDowngrade } from '@/features/collections/lib/importers/protocolDowngrades';
import { cn } from '@/lib/shared/utils';
import { type ImportType, importFormatName } from './import-dialog-data';

export type ImportStatusBannerProps =
  | { status: 'idle' }
  | {
      status: 'success';
      warnings: ImportWarning[];
      environmentOnlyName: string | null;
      /** Name of the collection that was imported (shown in the success message). */
      collectionName?: string | null;
      onDismiss: () => void;
    }
  | {
      status: 'error';
      errorMessage: string;
      /** Errors stay until dismissed (they used to vanish after 3 s). */
      onDismiss?: () => void;
    };

export function ImportStatusBanner(props: ImportStatusBannerProps) {
  const [showAll, setShowAll] = useState(false);
  if (props.status === 'idle') return null;

  if (props.status === 'error') {
    return (
      <Floater
        radius="panel"
        elevation="inset"
        role="alert"
        className="p-3.5 flex items-start gap-2.5 border border-danger/30 bg-danger/10"
      >
        <AlertCircle size={16} className="text-danger shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="text-sp-13 text-danger font-medium">Import failed</div>
          <p className="text-sp-12 text-danger/80 mt-0.5 break-words">{props.errorMessage}</p>
        </div>
        {props.onDismiss && (
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={props.onDismiss}
            className="shrink-0 rounded-sp-btn p-1 text-danger/80 hover:bg-sp-hover hover:text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </Floater>
    );
  }

  const { warnings, environmentOnlyName, collectionName, onDismiss } = props;

  if (warnings.length === 0) {
    return (
      <Floater
        radius="panel"
        elevation="inset"
        className="p-3.5 flex items-center gap-2.5 border border-success/30 bg-success/10"
      >
        <CheckCircle2 size={16} className="text-success shrink-0" aria-hidden="true" />
        <span className="text-sp-13 text-success font-medium">
          {environmentOnlyName
            ? `Imported environment: ${environmentOnlyName}`
            : collectionName
              ? `Imported "${collectionName}"`
              : 'Collection imported successfully'}
        </span>
      </Floater>
    );
  }

  return (
    <Floater
      radius="panel"
      elevation="inset"
      className="p-3.5 border border-warning/30 bg-warning/10"
    >
      <div className="flex items-center justify-between gap-3 mb-2">
        <div className="flex items-center gap-2 text-warning font-medium text-sp-13">
          <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
          <span>
            {collectionName ? `Imported "${collectionName}"` : 'Imported'} with {warnings.length}{' '}
            warning{warnings.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const text = warnings.map(describeWarning).join('\n');
              navigator.clipboard
                ?.writeText(text)
                .then(() => toast.success('Warnings copied'))
                .catch(() => toast.error("Couldn't copy warnings"));
            }}
            className={cn(
              'inline-flex items-center h-7 px-3 rounded-sp-btn',
              'bg-sp-surface border border-sp-line text-sp-text text-sp-11 font-medium',
              'hover:bg-sp-hover transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            Copy warnings
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className={cn(
              'inline-flex items-center h-7 px-3 rounded-sp-btn',
              'bg-sp-surface border border-sp-line text-sp-text text-sp-11 font-medium',
              'hover:bg-sp-hover transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
            )}
          >
            Dismiss
          </button>
        </div>
      </div>
      <ul className="space-y-1 text-sp-12 text-sp-muted max-h-40 overflow-y-auto pr-1">
        {(showAll ? warnings : warnings.slice(0, WARNING_CAP)).map((warning, index) => (
          <li key={index} className="flex gap-2">
            <span className="text-warning/70 shrink-0">›</span>
            <span>{describeWarning(warning)}</span>
          </li>
        ))}
        {!showAll && warnings.length > WARNING_CAP && (
          <li className="text-sp-muted italic">
            … and {warnings.length - WARNING_CAP} more{' '}
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="not-italic underline text-sp-text hover:text-warning"
            >
              Show all {warnings.length}
            </button>
          </li>
        )}
      </ul>
    </Floater>
  );
}

const WARNING_CAP = 20;

export function describeWarning(warning: ImportWarning): string {
  switch (warning.kind) {
    case 'unrecognized-body':
      return `Unknown body shape in "${warning.requestName}" — preserved on round-trip but not editable`;
    case 'unrecognized-script-type':
      return `Script type "${warning.scriptType}" dropped from "${warning.requestName}"`;
    case 'unsupported-auth':
      return `Auth "${warning.authType}" not supported in "${warning.requestName}"`;
    case 'unsupported-method':
      return `Method "${warning.method}" not supported — "${warning.requestName}" imported as GET`;
    case 'unknown-dynamic-var':
      return `{{$${warning.varName}}} referenced ${warning.count}× but not implemented`;
    case 'bruno-syntax':
      return `Bruno-specific syntax "${warning.pattern}" in "${warning.requestName}"`;
    case 'platform-unsupported':
      return `${warning.feature} not available on this platform (${warning.requestName})`;
    case 'schema-version':
      return `${warning.format} v${warning.version}: ${warning.note}`;
    case 'har-cookies-discarded':
      return `Cookies were discarded from "${warning.requestName}"`;
    case 'har-redirect':
      return `Redirect (${warning.status}) captured for "${warning.requestName}"`;
    case 'har-response-discarded':
      return `Response content was discarded from "${warning.requestName}"`;
    case 'har-entry-discarded':
      return `${warning.entry} was discarded: ${warning.reason}`;
    case 'har-field-discarded':
      return `${warning.field} was discarded from "${warning.requestName}"`;
    case 'har-lossy-body':
      return `${warning.detail} in "${warning.requestName}"`;
    case 'unsupported-option':
      return `cURL option "${warning.option}" is not supported`;
    case 'unresolved-file':
      return `Local file "${warning.path}" from ${warning.option} was not read`;
    case 'unmodelled-construct':
      return `${warning.detail} ("${warning.requestName}")`;
    case 'security-downgrade':
      return `Security downgrade in "${warning.requestName}": ${warning.detail} (${warning.setting})`;
    case 'protocol-downgraded':
      return describeProtocolDowngrade(warning);
    default:
      return 'Unknown warning';
  }
}

interface ImportFormatMismatchProps {
  /** Format the file looks like. */
  detected: Exclude<ImportType, 'url'>;
  /** The selected card. */
  selected: Exclude<ImportType, 'url'>;
  /** Import the file as the chosen format. */
  onChoose: (type: Exclude<ImportType, 'url'>) => void;
}

/** "This looks like an OpenAPI file" prompt when a picked file disagrees with the card. */
export function ImportFormatMismatch({ detected, selected, onChoose }: ImportFormatMismatchProps) {
  const detectedName = importFormatName(detected);
  const selectedName = importFormatName(selected);
  const article = /^[aeiou]/i.test(detectedName) ? 'an' : 'a';
  const buttonClass = cn(
    'inline-flex items-center h-7 px-3 rounded-sp-btn text-sp-11 font-medium transition-colors',
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
  );
  return (
    <Floater
      radius="panel"
      elevation="inset"
      role="status"
      className="p-3.5 flex flex-wrap items-center justify-between gap-3 border border-info/30 bg-info/10"
    >
      <div className="flex items-center gap-2 text-sp-13 text-sp-text">
        <AlertCircle size={16} className="text-info shrink-0" aria-hidden="true" />
        <span>{`This looks like ${article} ${detectedName} file. Import it as ${detectedName}?`}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onChoose(selected)}
          className={cn(
            buttonClass,
            'border border-sp-line bg-sp-surface text-sp-text hover:bg-sp-hover'
          )}
        >
          {`Import as ${selectedName}`}
        </button>
        <button
          type="button"
          onClick={() => onChoose(detected)}
          className={cn(buttonClass, 'bg-sp-accent text-white hover:opacity-90')}
        >
          {`Import as ${detectedName}`}
        </button>
      </div>
    </Floater>
  );
}
