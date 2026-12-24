import { toast } from 'sonner';
import {
  describeImportWarning,
  type ImportWarning,
} from '@/features/collections/lib/importers/types';

const SHOWN = 3;

/** Confirms a cURL command pasted into the URL bar, and names what it could not take over. */
export function curlImportToast(warnings: readonly ImportWarning[], undo: () => void): void {
  const action = { label: 'Undo', onClick: undo };
  if (warnings.length === 0) {
    toast.success('Imported cURL command', { action });
    return;
  }
  const lines = warnings.slice(0, SHOWN).map((warning) => `${describeImportWarning(warning)}.`);
  if (warnings.length > SHOWN) lines.push(`And ${warnings.length - SHOWN} more.`);
  toast.warning('Imported cURL command, but not all of it', {
    description: lines.join(' '),
    action,
    duration: 10_000,
  });
}
