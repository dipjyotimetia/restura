// @vitest-environment node
import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

let template: MenuItemConstructorOptions[] = [];
vi.mock('electron', () => ({
  app: { name: 'Restura' },
  BrowserWindow: { getFocusedWindow: () => null },
  Menu: {
    buildFromTemplate: (items: MenuItemConstructorOptions[]) => {
      template = items;
      return {};
    },
  },
}));

import { createApplicationMenu } from '../menu';

const platform = process.platform;
const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { value });
afterEach(() => setPlatform(platform));

function build(os: string) {
  setPlatform(os);
  const window = {
    isDestroyed: () => false,
    webContents: { undo: vi.fn(), redo: vi.fn(), selectAll: vi.fn(), sendInputEvent: vi.fn() },
  };
  createApplicationMenu(window as never);
  const submenu = (label: string) =>
    template.find((item) => item.label === label)?.submenu as MenuItemConstructorOptions[];
  return { window, edit: submenu('Edit'), view: submenu('View') };
}

describe('Edit menu', () => {
  it.each([
    ['Undo', 'undo', 'Z'],
    ['Redo', 'redo', 'Y'],
    ['Select All', 'selectAll', 'A'],
  ] as const)(
    '%s sends its key when clicked, so code editors take it',
    (label, action, keyCode) => {
      const { window, edit } = build('linux');
      const click = edit.find((item) => item.label === label)?.click as (...a: unknown[]) => void;
      click({}, window, { triggeredByAccelerator: false });
      expect(window.webContents.sendInputEvent.mock.calls.map(([event]) => event)).toEqual([
        { type: 'keyDown', keyCode, modifiers: ['control'] },
        { type: 'keyUp', keyCode, modifiers: ['control'] },
      ]);
      // A key the page left alone must not be sent again.
      window.webContents.sendInputEvent.mockClear();
      click({}, window, { triggeredByAccelerator: true });
      expect(window.webContents.sendInputEvent).not.toHaveBeenCalled();
      expect(window.webContents[action]).toHaveBeenCalledOnce();
    }
  );

  it('keeps the system roles on macOS', () => {
    const { edit } = build('darwin');
    expect(edit.map((item) => item.role)).toEqual(
      expect.arrayContaining(['undo', 'redo', 'selectAll'])
    );
  });
});

describe('View menu', () => {
  it('zooms in without Shift and with the number pad', () => {
    const keys = build('linux')
      .view.filter((item) => item.visible === false)
      .map((item) => [item.role, item.accelerator]);
    expect(keys).toEqual([
      ['zoomIn', 'CmdOrCtrl+='],
      ['zoomIn', 'CmdOrCtrl+numadd'],
      ['zoomOut', 'CmdOrCtrl+numsub'],
      ['resetZoom', 'CmdOrCtrl+num0'],
    ]);
  });
});
