// @vitest-environment node

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAMAGED_PREFIX, SavedDataGuard } from '../saved-data-guard';

let userData: string;
const database = () => path.join(userData, 'IndexedDB');
const leveldb = () => path.join(database(), 'file__0.indexeddb.leveldb');
const damagedFolders = () => fs.readdirSync(userData).filter((n) => n.startsWith(DAMAGED_PREFIX));
const table = (root: string) =>
  fs.readFileSync(path.join(root, 'file__0.indexeddb.leveldb', '000005.ldb'), 'utf8');

function writeDatabase(content: string): void {
  fs.rmSync(database(), { recursive: true, force: true });
  const blobs = path.join(database(), 'file__0.indexeddb.blob', '1', '00');
  fs.mkdirSync(leveldb(), { recursive: true });
  fs.mkdirSync(blobs, { recursive: true });
  fs.writeFileSync(path.join(leveldb(), '000005.ldb'), content);
  fs.writeFileSync(path.join(leveldb(), '000006.log'), content);
  fs.writeFileSync(path.join(leveldb(), 'LOCK'), '');
  fs.writeFileSync(path.join(blobs, '7'), content);
}

const statePath = () => path.join(userData, 'saved-data-copies', 'state.json');

/** One launch of the app, up to the point where the renderer has looked. */
function launch(rows: number | 'unopenable') {
  const guard = new SavedDataGuard(userData);
  guard.beforeFirstWindow();
  const problem = guard.report(
    rows === 'unopenable' ? { status: 'unopenable' } : { status: 'open', rows }
  );
  return { guard, problem };
}

/** Damage a database that held data: the next launch finds an empty one. */
function loseData() {
  writeDatabase('good');
  launch(5);
  const guard = new SavedDataGuard(userData);
  guard.beforeFirstWindow();
  writeDatabase('new and empty');
  return { guard, problem: guard.report({ status: 'open', rows: 0 }) };
}

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-data-'));
});
afterEach(() => fs.rmSync(userData, { recursive: true, force: true }));

describe('SavedDataGuard', () => {
  it('says nothing on a first install or over a database that was always empty', () => {
    expect(launch(0).problem).toBeNull();
    writeDatabase('schema only');
    expect(launch(0).problem).toBeNull();
  });

  it('sets a lost database aside with the last good copy, and restores that', () => {
    writeDatabase('good');
    expect(launch(5).problem).toBeNull();
    // Damaged while Restura was closed; Chromium then empties it at the next launch.
    fs.writeFileSync(path.join(leveldb(), '000005.ldb'), 'damaged');
    const guard = new SavedDataGuard(userData);
    guard.beforeFirstWindow();
    writeDatabase('new and empty');
    const problem = guard.report({ status: 'open', rows: 0 });

    const [folder] = damagedFolders();
    expect(problem).toEqual({
      kind: 'lost',
      folder: path.join(userData, folder as string),
      copyMadeAt: expect.stringMatching(/^\d{4}-/),
    });
    expect(table(path.join(userData, folder as string, 'IndexedDB'))).toBe('damaged');
    // A second window, or a reload, is told as well until the user has answered.
    expect(guard.report({ status: 'open', rows: 1 })).toEqual(problem);

    guard.chooseForNextStart('restore');
    expect(launch(5).problem).toBeNull();
    expect(table(database())).toBe('good');
    expect(damagedFolders()).toHaveLength(2);
  });

  it('is told once: work started after the loss is not announced as lost', () => {
    writeDatabase('good');
    launch(5);
    const { guard } = launch(0);
    guard.dismiss();
    expect(guard.report({ status: 'open', rows: 0 })).toBeNull();
    expect(launch(0).problem).toBeNull();
  });

  it('offers a lost database again at every start until the user has answered', () => {
    const { problem } = loseData();
    expect(problem?.copyMadeAt).toBeDefined();
    // Closed without an answer; the empty app has saved its defaults by now.
    expect(launch(3).problem).toEqual(problem);
    const { guard, problem: again } = launch(3);
    expect(again).toEqual(problem);
    guard.chooseForNextStart('restore');
    expect(launch(5).problem).toBeNull();
    expect(table(database())).toBe('good');
    expect(launch(5).problem).toBeNull();
  });

  it('offers it again when restoring failed, and leaves the database as it was', () => {
    const { guard, problem } = loseData();
    guard.chooseForNextStart('restore');
    const copy = path.join(problem?.folder ?? '', 'last-good-copy');
    fs.renameSync(copy, `${copy}-away`);
    expect(launch(3).problem).toEqual({ kind: 'lost', folder: problem?.folder });
    expect(table(database())).toBe('new and empty');
    expect(damagedFolders()).toHaveLength(1);

    fs.renameSync(`${copy}-away`, copy);
    const next = launch(3);
    expect(next.problem).toEqual(problem);
    next.guard.chooseForNextStart('restore');
    expect(launch(5).problem).toBeNull();
    expect(table(database())).toBe('good');
  });

  it('still restores when a window reports after the choice', () => {
    const { guard } = loseData();
    guard.chooseForNextStart('restore');
    guard.report({ status: 'open', rows: 1 });
    launch(5);
    expect(table(database())).toBe('good');
  });

  it('restores in the same millisecond that the damaged data was set aside', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { guard } = loseData();
      guard.chooseForNextStart('restore');
      launch(5);
      expect(table(database())).toBe('good');
      expect(damagedFolders()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets the choice when the user continues instead of restarting', () => {
    const { guard } = loseData();
    guard.chooseForNextStart('restore');
    guard.dismiss();
    writeDatabase('newer work');
    expect(launch(5).problem).toBeNull();
    expect(table(database())).toBe('newer work');
  });

  it('drops the notice and the choice once the database opens after all', () => {
    writeDatabase('good');
    launch(5);
    const { guard } = launch('unopenable');
    guard.chooseForNextStart('start-empty');
    expect(guard.report({ status: 'open', rows: 5 })).toBeNull();
    expect(launch(5).problem).toBeNull();
    expect(table(database())).toBe('good');
  });

  it.each([
    ['before there was a guard', () => fs.rmSync(statePath(), { force: true })],
    ['while its own record was unreadable', () => fs.writeFileSync(statePath(), '{')],
  ])('notices a database damaged %s', (_when, forget) => {
    launch(0);
    writeDatabase('damaged');
    forget();
    const { problem } = launch(0);
    expect(problem).toEqual({ kind: 'lost', folder: expect.stringContaining(DAMAGED_PREFIX) });
    expect(table(path.join(problem?.folder ?? '', 'IndexedDB'))).toBe('damaged');
  });

  it('does not touch a database that cannot be opened until the user chooses', () => {
    writeDatabase('good');
    launch(5);
    fs.writeFileSync(path.join(leveldb(), '000006.log'), 'broken');
    const { guard, problem } = launch('unopenable');
    expect(problem).toMatchObject({ kind: 'unopenable', folder: database() });
    expect(problem?.copyMadeAt).toBeDefined();
    expect(damagedFolders()).toEqual([]);

    guard.chooseForNextStart('start-empty');
    expect(launch(0).problem).toBeNull();
    const [folder] = damagedFolders();
    const kept = path.join(userData, folder as string, 'IndexedDB', 'file__0.indexeddb.leveldb');
    expect(fs.readFileSync(path.join(kept, '000006.log'), 'utf8')).toBe('broken');
    expect(fs.existsSync(database())).toBe(false);
  });

  it('refuses to restore when there is no copy', () => {
    const { guard, problem } = launch('unopenable');
    expect(problem).toEqual({ kind: 'unopenable', folder: database() });
    expect(() => guard.chooseForNextStart('restore')).toThrow('no copy');
  });

  it('puts the database back when the copy cannot be used', () => {
    writeDatabase('good');
    launch(5);
    writeDatabase('broken');
    const { guard } = launch('unopenable');
    guard.chooseForNextStart('restore');
    fs.rmSync(path.join(userData, 'saved-data-copies', 'good'), { recursive: true });
    new SavedDataGuard(userData).beforeFirstWindow();
    expect(table(database())).toBe('broken');
  });

  it('keeps a copy of its own, so damage inside a file does not reach it', () => {
    writeDatabase('good');
    launch(5);
    fs.writeFileSync(path.join(leveldb(), '000005.ldb'), 'damaged in place');
    const good = path.join(userData, 'saved-data-copies', 'good');
    expect(table(good)).toBe('good');
    expect(fs.existsSync(path.join(good, 'file__0.indexeddb.leveldb', 'LOCK'))).toBe(false);
  });

  it('links the finished files of a very large database instead of copying them', () => {
    writeDatabase('good');
    fs.truncateSync(path.join(leveldb(), '000005.ldb'), 101 * 1024 * 1024);
    launch(5);
    const good = path.join(userData, 'saved-data-copies', 'good');
    const links = (...parts: string[]) => fs.statSync(path.join(good, ...parts)).nlink;
    expect(links('file__0.indexeddb.leveldb', '000005.ldb')).toBe(2);
    expect(links('file__0.indexeddb.blob', '1', '00', '7')).toBe(2);
    expect(links('file__0.indexeddb.leveldb', '000006.log')).toBe(1);
  });

  it('links them too when a real copy would nearly fill the disk', () => {
    writeDatabase('good');
    new SavedDataGuard(userData, () => 200 * 1024 * 1024).beforeFirstWindow();
    const latest = path.join(userData, 'saved-data-copies', 'latest', 'file__0.indexeddb.leveldb');
    expect(fs.statSync(path.join(latest, '000005.ldb')).nlink).toBe(2);
    expect(fs.statSync(path.join(latest, '000006.log')).nlink).toBe(1);
  });

  it('leaves no copy behind when the user clears everything', () => {
    writeDatabase('good');
    launch(5);
    const { guard } = launch(0);
    const kept = 'restura-vault.corrupt-2026-12-25T01-02-03-004Z.json';
    fs.writeFileSync(path.join(userData, kept), 'x');
    fs.writeFileSync(path.join(userData, 'restura-vault.json'), 'x');
    guard.deleteCopies();
    expect(fs.readdirSync(userData).sort()).toEqual([
      'IndexedDB',
      'restura-vault.json',
      'saved-data-copies',
    ]);
    expect(fs.readdirSync(path.join(userData, 'saved-data-copies'))).toEqual(['state.json']);
    // Empty by choice: nothing to announce at the next launch.
    expect(launch(0).problem).toBeNull();
  });
});
