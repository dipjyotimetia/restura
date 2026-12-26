import { type ComponentType, useState } from 'react';

interface SourceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (datasetId: string) => void;
}

/** Stands in for the "New dataset" menu: a button that opens one of its dialogs. */
export function DialogHarness({
  Dialog,
  onCreated,
}: {
  Dialog: ComponentType<SourceDialogProps>;
  onCreated?: (datasetId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Dialog open={open} onOpenChange={setOpen} {...(onCreated ? { onCreated } : {})} />
    </>
  );
}
