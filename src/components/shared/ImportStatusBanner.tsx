import { X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { ImportWarning } from '@/features/collections/lib/importers';
import { describeProtocolDowngrade } from '@/features/collections/lib/importers/protocolDowngrades';
import { plural } from '@/lib/shared/plural';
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

const BANNER = 'rounded-sp-card p-3 text-sp-13';

export function ImportStatusBanner(props: ImportStatusBannerProps) {
  const [showAll, setShowAll] = useState(false);
  if (props.status === 'idle') return null;

  if (props.status === 'error') {
    return (
      <div
        role="alert"
        className={cn(BANNER, 'flex items-start justify-between gap-3 bg-danger/10')}
      >
        <div className="min-w-0 text-danger">
          <p className="font-medium">Import failed</p>
          <p className="mt-0.5 text-sp-12 break-words">{props.errorMessage}</p>
        </div>
        {props.onDismiss && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Dismiss error"
            onClick={props.onDismiss}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  }

  const { warnings, environmentOnlyName, collectionName, onDismiss } = props;

  if (warnings.length === 0) {
    return (
      <p className={cn(BANNER, 'bg-success/10 font-medium text-success')}>
        {environmentOnlyName
          ? `Imported environment: ${environmentOnlyName}`
          : collectionName
            ? `Imported "${collectionName}"`
            : 'Collection imported'}
      </p>
    );
  }

  return (
    <div className={cn(BANNER, 'bg-warning/10')}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="font-medium text-warning">
          {collectionName ? `Imported "${collectionName}"` : 'Imported'} with{' '}
          {plural(warnings.length, 'warning')}
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const text = warnings.map(describeWarning).join('\n');
              navigator.clipboard
                ?.writeText(text)
                .then(() => toast.success('Warnings copied'))
                .catch(() => toast.error("Couldn't copy warnings"));
            }}
          >
            Copy warnings
          </Button>
          <Button variant="outline" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
      <ul className="max-h-40 space-y-1 overflow-y-auto pr-1 text-sp-12 text-sp-text">
        {(showAll ? warnings : warnings.slice(0, WARNING_CAP)).map((warning, index) => (
          <li key={index}>{describeWarning(warning)}</li>
        ))}
        {!showAll && warnings.length > WARNING_CAP && (
          <li>
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="underline underline-offset-2 hover:text-warning"
            >
              Show all {warnings.length}
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

const WARNING_CAP = 20;

export function describeWarning(warning: ImportWarning): string {
  switch (warning.kind) {
    case 'unrecognized-body':
      return `Unknown body shape in "${warning.requestName}", kept for export but not editable`;
    case 'unrecognized-script-type':
      return `Script type "${warning.scriptType}" dropped from "${warning.requestName}"`;
    case 'unsupported-auth':
      return `Auth "${warning.authType}" not supported in "${warning.requestName}"`;
    case 'unsupported-method':
      return `Method "${warning.method}" not supported, so "${warning.requestName}" was imported as GET`;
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
  return (
    <div
      role="status"
      className={cn(
        BANNER,
        'flex flex-wrap items-center justify-between gap-3 bg-info/10 text-sp-text'
      )}
    >
      <span>{`This looks like ${article} ${detectedName} file. Import it as ${detectedName}?`}</span>
      <div className="flex items-center gap-1.5">
        <Button variant="outline" size="sm" onClick={() => onChoose(selected)}>
          {`Import as ${selectedName}`}
        </Button>
        <Button size="sm" onClick={() => onChoose(detected)}>
          {`Import as ${detectedName}`}
        </Button>
      </div>
    </div>
  );
}
