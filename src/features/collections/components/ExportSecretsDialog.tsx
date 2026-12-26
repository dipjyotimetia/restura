import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { plural } from '@/lib/shared/plural';

/**
 * Shown before exporting a collection that contains plaintext (inline)
 * secrets. Exports default to REDACTED — the file is shared with teammates,
 * committed to git, pasted into chat tools — and including credentials is an
 * explicit opt-in per export. Keychain-handle secrets are never at risk here
 * (they export as opaque `{{handle:label}}` placeholders either way).
 */
interface Props {
  /** Number of plaintext secrets found; null/0 closes the dialog. */
  secretCount: number;
  open: boolean;
  onCancel: () => void;
  /** Called with the user's choice; the caller runs the actual export. */
  onExport: (includeSecrets: boolean) => void;
}

export function ExportSecretsDialog({ secretCount, open, onCancel, onExport }: Props) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>This export contains secrets</DialogTitle>
          <DialogDescription>
            {plural(secretCount, 'secret')} (tokens, passwords, API keys) can be read by anyone who
            gets the file. Without them, the auth settings are kept and the values are blank.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="outline" onClick={() => onExport(true)}>
            Export with secrets
          </Button>
          <Button onClick={() => onExport(false)}>Export without secrets</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
