import type { BrowserWindow, ContextMenuParams, MenuItemConstructorOptions } from 'electron';
import { Menu } from 'electron';

const MAX_SUGGESTIONS = 5;

type Params = Pick<
  ContextMenuParams,
  'isEditable' | 'selectionText' | 'editFlags' | 'dictionarySuggestions' | 'misspelledWord'
>;

/** Cut / Copy / Paste for a field or a selection; empty anywhere else. */
export function editContextMenuTemplate(
  params: Params,
  replaceMisspelling: (word: string) => void
): MenuItemConstructorOptions[] {
  const { isEditable, editFlags } = params;
  const selectAll = { role: 'selectAll' as const, enabled: editFlags.canSelectAll };
  if (!isEditable) {
    if (!params.selectionText.trim()) return [];
    return [{ role: 'copy', enabled: editFlags.canCopy }, { type: 'separator' }, selectAll];
  }
  const suggestions = params.misspelledWord
    ? params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS)
    : [];
  return [
    ...suggestions.map((word) => ({ label: word, click: () => replaceMisspelling(word) })),
    ...(suggestions.length > 0 ? [{ type: 'separator' as const }] : []),
    { role: 'cut', enabled: editFlags.canCut },
    { role: 'copy', enabled: editFlags.canCopy },
    { role: 'paste', enabled: editFlags.canPaste },
    { type: 'separator' },
    selectAll,
  ];
}

/**
 * Electron shows no context menu of its own. Rows and code editors that open the
 * app's menus cancel the event in the page, so it never gets here for them.
 */
export function attachEditContextMenu(window: BrowserWindow): void {
  const { webContents } = window;
  webContents.on('context-menu', (_event, params) => {
    const template = editContextMenuTemplate(params, (word) =>
      webContents.replaceMisspelling(word)
    );
    if (template.length > 0) Menu.buildFromTemplate(template).popup({ window });
  });
}
