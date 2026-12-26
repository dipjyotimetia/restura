import { type ChangeEvent, useRef } from 'react';
import { Button } from '@/components/ui/button';

interface ImportFolderPickerProps {
  onFolderPicked: (event: ChangeEvent<HTMLInputElement>) => void;
}

/**
 * "Import folder" for Postman v3 collection folders (#1200).
 * `webkitdirectory` works in browsers and Electron's renderer alike, so no
 * IPC is involved; the picked Files are read by the shared folder walk.
 */
export function ImportFolderPicker({ onFolderPicked }: ImportFolderPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        aria-label="Postman v3 collection folder"
        data-testid="postman-folder-input"
        onChange={onFolderPicked}
        {...({ webkitdirectory: '' } as Record<string, string>)}
      />
      <Button variant="outline" onClick={() => inputRef.current?.click()}>
        Import folder (Postman v3)
      </Button>
    </>
  );
}
