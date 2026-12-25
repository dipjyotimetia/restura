import type * as Monaco from 'monaco-editor';

/**
 * Models retained by @monaco-editor/react must be explicitly released when
 * their owning workspace tab closes. Keeping this registry separate from the
 * editor setup avoids pulling Monaco into the eager request store bundle.
 */
const retainedModelsByOwner = new Map<string, Map<string, Monaco.editor.ITextModel>>();

export function retainMonacoModel(
  owner: string,
  path: string,
  model: Monaco.editor.ITextModel
): void {
  let models = retainedModelsByOwner.get(owner);
  if (!models) {
    models = new Map();
    retainedModelsByOwner.set(owner, models);
  }

  const previous = models.get(path);
  if (previous && previous !== model) previous.dispose();
  models.set(path, model);
}

/**
 * `editor.addAction` whose registration ends with the editor. Monaco keeps an
 * added action in its global command registry until the returned disposable is
 * disposed, also after the editor is gone, and with it the editor's whole DOM.
 */
export function addEditorAction(
  editor: Monaco.editor.IStandaloneCodeEditor,
  action: Monaco.editor.IActionDescriptor
): void {
  const registration = editor.addAction(action);
  editor.onDidDispose(() => registration.dispose());
}

const sameText = (a: string, b: string): boolean =>
  a === b || a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n');

/**
 * Bring `editor`'s model up to `value`. @monaco-editor/react ignores the value
 * prop when it attaches a model that already exists (a retained one, after a
 * remount or a path switch), so an update made while that model was detached
 * would never show. Applied as an edit: undo history, cursor and scroll survive.
 */
export function syncEditorModelValue(
  editor: Monaco.editor.IStandaloneCodeEditor,
  value: string,
  readOnly: boolean
): void {
  const model = editor.getModel();
  // Monaco normalises line endings, so compare without them.
  if (!model || sameText(model.getValue(), value)) return;
  if (readOnly) {
    model.setValue(value);
    return;
  }
  const viewState = editor.saveViewState();
  model.pushStackElement();
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value }], () => null);
  model.pushStackElement();
  if (viewState) editor.restoreViewState(viewState);
}

export function disposeRetainedMonacoModelsForOwner(owner: string): void {
  const models = retainedModelsByOwner.get(owner);
  if (!models) return;
  retainedModelsByOwner.delete(owner);
  for (const model of models.values()) model.dispose();
}
