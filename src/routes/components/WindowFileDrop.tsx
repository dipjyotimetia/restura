import { FileDown } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { firstOfDropped } from '@/components/shared/lib/firstOfDropped';

const hasFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * A non-file drag whose default drop action is navigating the window (a link,
 * a URL, selected text). Editable targets keep the browser's own text drop.
 */
const isNavigatingDrop = (event: DragEvent) => {
  if (hasFiles(event)) return false;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')
  ) {
    return false;
  }
  return true;
};

/**
 * Drop a collection / environment / spec file anywhere on the window to
 * import it. Only file drags count, and any drop an inner target already
 * handled (form-data files, the import dialog's own zone) is left alone — the
 * listeners run in the bubble phase after React's handlers. Also stops the
 * browser / Electron window from navigating to a dropped file or link (drops
 * into editable fields keep their normal text-insert behaviour).
 */
export function WindowFileDrop({ onFile }: { onFile: (file: File) => void }) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);
  const importFile = useEffectEvent(onFile);

  useEffect(() => {
    const reset = () => {
      depth.current = 0;
      setActive(false);
    };
    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth.current += 1;
      setActive(true);
    };
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setActive(false);
    };
    const onOver = (event: DragEvent) => {
      // Allow the drop (and keep the window from navigating to the file).
      if (hasFiles(event)) event.preventDefault();
      // Links / URLs: accept the drop here so it can be cancelled below
      // instead of navigating the window (which would also be a reload-like
      // page replacement in the browser build).
      else if (isNavigatingDrop(event)) event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) {
        if (isNavigatingDrop(event)) event.preventDefault();
        return;
      }
      const handled = event.defaultPrevented;
      event.preventDefault();
      reset();
      if (handled) return;
      const file = firstOfDropped(event.dataTransfer?.files);
      if (file) importFile(file);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', reset);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', reset);
    };
  }, []);

  if (!active) return null;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-6 animate-sp-fade-in"
    >
      <div className="sp-overlay flex flex-col items-center gap-3 rounded-sp-window px-8 py-7 text-center text-sp-13 font-medium text-sp-text">
        <FileDown className="size-6 text-sp-accent" />
        Drop to import a collection, environment, or spec
      </div>
    </div>
  );
}
