import { describe, expect, it } from 'vitest';
import {
  classifySyncPath,
  isIgnorableSyncEntry,
  originalPathOfConflictCopy,
} from './conflict-copies';

describe('classifySyncPath', () => {
  const table: Array<[string, ReturnType<typeof classifySyncPath>]> = [
    // Dropbox
    [
      'users/get (conflicted copy 2026-12-09).yml',
      { kind: 'conflict-copy', provider: 'dropbox', originalPath: 'users/get.yml' },
    ],
    [
      "get (Alice's conflicted copy 2026-12-09).yml",
      { kind: 'conflict-copy', provider: 'dropbox', originalPath: 'get.yml' },
    ],
    [
      "get (Alice Smith's conflicted copy 2026-12-09 (1)).yaml",
      { kind: 'conflict-copy', provider: 'dropbox', originalPath: 'get.yaml' },
    ],
    // Nextcloud / ownCloud (time suffix)
    [
      'get (conflicted copy 2026-12-09 123456).yml',
      { kind: 'conflict-copy', provider: 'nextcloud', originalPath: 'get.yml' },
    ],
    [
      'get (conflicted copy alice 2026-12-09 123456).yml',
      { kind: 'conflict-copy', provider: 'nextcloud', originalPath: 'get.yml' },
    ],
    // Syncthing
    [
      'a/get.sync-conflict-20261209-123456-ABCDEFG.yml',
      { kind: 'conflict-copy', provider: 'syncthing', originalPath: 'a/get.yml' },
    ],
    // iCloud Drive
    ['get 2.yml', { kind: 'conflict-copy', provider: 'icloud', originalPath: 'get.yml' }],
    [
      'opencollection 3.yaml',
      { kind: 'conflict-copy', provider: 'icloud', originalPath: 'opencollection.yaml' },
    ],
    // OneDrive
    [
      'get-DESKTOP-ABC123.yml',
      { kind: 'conflict-copy', provider: 'onedrive', originalPath: 'get.yml' },
    ],
    [
      '_folder-LAPTOP-7Q2.yml',
      { kind: 'conflict-copy', provider: 'onedrive', originalPath: '_folder.yml' },
    ],
    // iCloud placeholders (not downloaded yet)
    ['.get.yml.icloud', { kind: 'placeholder', provider: 'icloud', originalPath: 'get.yml' }],
    [
      'dir/.get.yml.icloud',
      { kind: 'placeholder', provider: 'icloud', originalPath: 'dir/get.yml' },
    ],
    // Partial / temporary downloads and writes
    ['get.yml.tmp', { kind: 'partial' }],
    ['.~tmp~get.yml', { kind: 'partial' }],
    ['.syncthing.get.yml.tmp', { kind: 'partial' }],
    ['get.yml.part', { kind: 'partial' }],
    ['get.yml.partial', { kind: 'partial' }],
    ['get.yml.crdownload', { kind: 'partial' }],
    ['~$get.yml', { kind: 'partial' }],
    ['.~lock.get.yml#', { kind: 'partial' }],
    ['get.yml.123e4567.tmp', { kind: 'partial' }],
    // Ordinary files are not misclassified
    ['get.yml', { kind: 'normal' }],
    ['get-users.yml', { kind: 'normal' }],
    ['create-order.yaml', { kind: 'normal' }],
    ['get 2fa.yml', { kind: 'normal' }],
    ['version 2.0.yml', { kind: 'normal' }],
    ['users/list-v2.yml', { kind: 'normal' }],
    ['README.md', { kind: 'normal' }],
    ['notes (copy).yml', { kind: 'normal' }],
    ['get-API.yml', { kind: 'normal' }],
  ];

  it.each(table)('%s', (input, expected) => {
    expect(classifySyncPath(input)).toEqual(expected);
  });

  it('normalises Windows separators', () => {
    expect(classifySyncPath('a\\b\\get (conflicted copy 2026-12-09).yml')).toEqual({
      kind: 'conflict-copy',
      provider: 'dropbox',
      originalPath: 'a/b/get.yml',
    });
  });
});

describe('helpers', () => {
  it('originalPathOfConflictCopy returns null for normal files and placeholders', () => {
    expect(originalPathOfConflictCopy('get.yml')).toBeNull();
    expect(originalPathOfConflictCopy('.get.yml.icloud')).toBeNull();
    expect(originalPathOfConflictCopy('get 2.yml')).toBe('get.yml');
  });

  it('isIgnorableSyncEntry covers copies, placeholders and partials', () => {
    expect(
      ['get.yml', 'get 2.yml', '.get.yml.icloud', 'get.yml.tmp'].map(isIgnorableSyncEntry)
    ).toMatchInlineSnapshot(`
      [
        false,
        true,
        true,
        true,
      ]
    `);
  });
});
