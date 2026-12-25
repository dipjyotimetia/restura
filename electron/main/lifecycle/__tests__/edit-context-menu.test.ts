// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { popup, buildFromTemplate } = vi.hoisted(() => {
  const popup = vi.fn();
  type Template = Array<{ label?: string; click?: () => void }>;
  return { popup, buildFromTemplate: vi.fn((_template: Template) => ({ popup })) };
});
vi.mock('electron', () => ({ Menu: { buildFromTemplate } }));

import { attachEditContextMenu, editContextMenuTemplate } from '../edit-context-menu';

const params = (over: object = {}) => ({
  isEditable: true,
  selectionText: '',
  misspelledWord: '',
  dictionarySuggestions: [] as string[],
  editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } as never,
  ...over,
});
const items = (over?: object) =>
  editContextMenuTemplate(params(over), vi.fn()).map((i) => i.role ?? i.label ?? '-');

beforeEach(() => {
  popup.mockClear();
  buildFromTemplate.mockClear();
});

describe('edit context menu', () => {
  it('offers the edit actions in a field, off where the page says so', () => {
    expect(items()).toEqual(['cut', 'copy', 'paste', '-', 'selectAll']);
    const [cut, , paste] = editContextMenuTemplate(params(), vi.fn());
    expect(cut?.enabled).toBe(false);
    expect(paste?.enabled).toBe(true);
  });

  it('offers Copy for selected text and nothing elsewhere', () => {
    expect(items({ isEditable: false, selectionText: 'abc' })).toEqual(['copy', '-', 'selectAll']);
    expect(items({ isEditable: false, selectionText: ' ' })).toEqual([]);
  });

  it('puts spelling suggestions first when the page has them', () => {
    const spelled = {
      misspelledWord: 'helo',
      dictionarySuggestions: ['hello', 'help', 'held', 'hero', 'halo', 'hell'],
    };
    expect(items(spelled).slice(0, 7)).toEqual([
      'hello',
      'help',
      'held',
      'hero',
      'halo',
      '-',
      'cut',
    ]);
  });

  it('opens on a right click in the window', () => {
    let show: (event: unknown, p: unknown) => void = () => undefined;
    const webContents = {
      on: vi.fn((_name: string, cb: typeof show) => {
        show = cb;
      }),
      replaceMisspelling: vi.fn(),
    };
    const window = { webContents };
    attachEditContextMenu(window as never);
    show({}, params({ isEditable: false }));
    expect(popup).not.toHaveBeenCalled();
    show({}, params({ misspelledWord: 'helo', dictionarySuggestions: ['hello'] }));
    expect(popup).toHaveBeenCalledWith({ window });
    buildFromTemplate.mock.calls[0]?.[0][0]?.click?.();
    expect(webContents.replaceMisspelling).toHaveBeenCalledWith('hello');
  });
});
