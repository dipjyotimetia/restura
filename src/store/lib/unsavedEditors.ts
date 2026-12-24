/**
 * Editors that keep a draft of their own until the user saves it (the workflow
 * builder). The desktop quit handshake lists them next to unsaved folder
 * collections, so quitting never drops a draft without asking.
 */
import { useEffect, useEffectEvent } from 'react';

interface UnsavedEditor {
  id: string;
  /** As the quit dialog lists it, e.g. `Workflow "Sign up"`. */
  name: string;
  /** Save the draft; returns why it could not be saved, or null. */
  save: () => string | null;
  discard: () => void;
}

const editors = new Map<string, UnsavedEditor>();

/** Report this editor's draft while `dirty`. */
export function useUnsavedEditor(dirty: boolean, editor: UnsavedEditor): void {
  const save = useEffectEvent(() => editor.save());
  const discard = useEffectEvent(() => editor.discard());
  const { id, name } = editor;
  useEffect(() => {
    if (!dirty) return;
    editors.set(id, { id, name, save: () => save(), discard: () => discard() });
    return () => {
      editors.delete(id);
    };
  }, [dirty, id, name]);
}

export function listUnsavedEditors() {
  return [...editors.values()].map(({ id, name }) => ({
    kind: 'editor' as const,
    collectionId: id,
    name,
    directoryPath: '',
  }));
}

export function saveUnsavedEditors(): Array<{ name: string; error: string }> {
  return [...editors.values()].flatMap((editor) => {
    const error = editor.save();
    // The effect cleanup runs with the next render, after the reply is built.
    if (error === null) editors.delete(editor.id);
    return error === null ? [] : [{ name: editor.name, error }];
  });
}

export function discardUnsavedEditors(): void {
  for (const editor of [...editors.values()]) {
    editor.discard();
    editors.delete(editor.id);
  }
}
