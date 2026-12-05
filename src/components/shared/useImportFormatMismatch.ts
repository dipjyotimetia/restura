import { useEffect, useState } from 'react';
import { type FormatMismatch, type ImportType, sniffImportFormat } from './import-dialog-data';

type FileFormat = Exclude<ImportType, 'url'>;

/**
 * The "this looks like a <format> file" prompt for picked/dropped files: every
 * file is sniffed and, when it looks like another format than the selected
 * card, the user chooses before anything is imported.
 *
 * The dialog stays mounted between opens, so the prompt (which holds the old
 * File) is dropped on close and when the format card changes, and `onClose`
 * clears any error banner, which no longer auto-clears.
 */
export function useImportFormatMismatch(opts: {
  open: boolean;
  activeFormat: ImportType;
  importFile: (file: File, type: FileFormat) => Promise<void>;
  onBeforeSniff: () => void;
  onClose: () => void;
}) {
  const { open, activeFormat, importFile, onBeforeSniff, onClose } = opts;
  const [mismatch, setMismatch] = useState<FormatMismatch | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset is keyed on open/format only
  useEffect(() => {
    setMismatch(null);
    if (!open) onClose();
  }, [open, activeFormat]);

  const importPickedFile = async (file: File) => {
    if (activeFormat === 'url') return;
    onBeforeSniff();
    const detected = await sniffImportFormat(file);
    if (detected && detected !== activeFormat) {
      setMismatch({ file, detected });
      return;
    }
    setMismatch(null);
    await importFile(file, activeFormat);
  };

  const chooseFormat = (type: FileFormat) => {
    const file = mismatch?.file;
    setMismatch(null);
    if (file) void importFile(file, type);
  };

  return { mismatch, importPickedFile, chooseFormat };
}
