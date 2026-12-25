/**
 * Keeps the renderer's database (the profile's `IndexedDB` folder) from being
 * lost without a word (ADR 0014, amendment 2026-12-25).
 *
 * Chromium deletes an IndexedDB it finds damaged and opens an empty one in its
 * place, which looks like a first install. So before the first window opens, the
 * folder is copied (`latest`). When the renderer then reports that it read its
 * data, that copy becomes the good one. When it finds nothing where there was
 * data before, or cannot open the database, the damaged files are set aside
 * under a dated name and the user is told, with the good copy on offer.
 *
 * Rows stay encrypted under the same key as in the database.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createLogger } from '@shared/runtime/logger';
import { z } from 'zod';
import type { SavedDataProblem, SavedDataReport } from '../../types/electron-api';

const log = createLogger('saved-data');

const DATABASE_DIR = 'IndexedDB';
const COPIES_DIR = 'saved-data-copies';
export const DAMAGED_PREFIX = 'saved-data-damaged-';
const GOOD_IN_DAMAGED = 'last-good-copy';

const StateSchema = z.object({
  /** The database held data when the renderer last read it. */
  hadData: z.boolean().default(false),
  /** What the user chose; done at the next start, before a window opens the database. */
  onNextStart: z.enum(['restore', 'start-empty']).optional(),
  /** The copy `restore` uses. */
  restoreFrom: z.string().optional(),
});
type State = z.infer<typeof StateSchema>;

/** Finished LevelDB tables and IndexedDB blobs are written once, then only deleted. */
function isWrittenOnce(file: string): boolean {
  return /\.(?:ldb|sst)$/.test(file) || path.dirname(file).split(path.sep).some(isBlobDir);
}
const isBlobDir = (segment: string): boolean => segment.endsWith('.indexeddb.blob');

function copyTree(from: string, to: string, linkWrittenOnce = false): void {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target, linkWrittenOnce);
    else if (entry.isFile() && entry.name !== 'LOCK') {
      if (linkWrittenOnce && isWrittenOnce(source)) fs.linkSync(source, target);
      else fs.copyFileSync(source, target, fs.constants.COPYFILE_FICLONE);
    }
  }
}

function sizeOf(dir: string): number {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const file = path.join(dir, entry.name);
      return entry.isDirectory() ? sizeOf(file) : fs.statSync(file).size;
    })
    .reduce((sum, size) => sum + size, 0);
}

/**
 * A database up to this size is copied for real at every start. In a larger one,
 * or on a nearly full disk, the files that never change again are hard-linked:
 * that takes no time or space and survives Chromium deleting the database, though
 * not damage to those very files.
 */
const MAX_FULL_COPY_BYTES = 100 * 1024 * 1024;
/** Left free by a real copy, so that the copy is not what fills the disk. */
const KEEP_FREE_BYTES = 200 * 1024 * 1024;

function freeBytesIn(dir: string): number {
  const { bavail, bsize } = fs.statfsSync(dir);
  return bavail * bsize;
}

function copyDatabase(from: string, to: string, free: number): void {
  const size = sizeOf(from);
  if (size <= MAX_FULL_COPY_BYTES && free - size >= KEEP_FREE_BYTES) {
    try {
      copyTree(from, to);
      return;
    } catch {
      fs.rmSync(to, { recursive: true, force: true });
    }
  }
  try {
    copyTree(from, to, true);
  } catch (err) {
    // Half a copy is worse than none.
    fs.rmSync(to, { recursive: true, force: true });
    throw err;
  }
}

export class SavedDataGuard {
  private readonly userData: string;
  private readonly database: string;
  private readonly latest: string;
  private readonly good: string;
  private readonly statePath: string;
  private readonly freeBytes: (dir: string) => number;
  /** Told to every window that asks until the user has dealt with it. */
  private problem: SavedDataProblem | null = null;
  /** The copy to offer. */
  private copy: string;

  constructor(userData: string, freeBytes = freeBytesIn) {
    this.userData = userData;
    this.freeBytes = freeBytes;
    this.database = path.join(userData, DATABASE_DIR);
    this.latest = path.join(userData, COPIES_DIR, 'latest');
    this.good = path.join(userData, COPIES_DIR, 'good');
    this.copy = this.good;
    this.statePath = path.join(userData, COPIES_DIR, 'state.json');
  }

  /** Call before anything can open the database. Never throws. */
  beforeFirstWindow(): void {
    this.attempt('user choice', () => this.carryOutChoice());
    this.attempt('copy', () => {
      fs.rmSync(this.latest, { recursive: true, force: true });
      if (!fs.existsSync(this.database)) return;
      copyDatabase(this.database, this.latest, this.freeBytes(this.userData));
    });
  }

  /** What the renderer found when it opened its database. */
  report(report: SavedDataReport): SavedDataProblem | null {
    if (report.status === 'unopenable') {
      this.problem ??= { kind: 'unopenable', folder: this.database, ...this.copyInfo(this.good) };
    } else if (report.rows > 0) {
      this.attempt('mark copy good', () => {
        if (fs.existsSync(this.latest)) {
          fs.rmSync(this.good, { recursive: true, force: true });
          fs.renameSync(this.latest, this.good);
        }
        this.writeState({ hadData: true });
      });
    } else if (this.readState().hadData) {
      this.attempt('set damaged data aside', () => this.setLostDataAside());
    }
    return this.problem;
  }

  dismiss(): void {
    this.problem = null;
  }

  /** Remember what to do at the next start. */
  chooseForNextStart(choice: 'restore' | 'start-empty'): void {
    const { hadData } = this.readState();
    if (choice === 'start-empty') {
      this.writeState({ hadData, onNextStart: choice });
      return;
    }
    if (!fs.existsSync(this.copy)) throw new Error('There is no copy to restore.');
    this.writeState({ hadData, onNextStart: choice, restoreFrom: this.copy });
  }

  /** "Clear all data" and "Secure delete": no copy may outlive the data. */
  deleteCopies(): void {
    this.problem = null;
    for (const name of fs.readdirSync(this.userData)) {
      if (
        name === COPIES_DIR ||
        name.startsWith(DAMAGED_PREFIX) ||
        /\.corrupt-[\dTZ-]+\.json$/.test(name)
      ) {
        fs.rmSync(path.join(this.userData, name), { recursive: true, force: true });
      }
    }
  }

  private carryOutChoice(): void {
    const { onNextStart, restoreFrom } = this.readState();
    if (!onNextStart) return;
    // Clear the request first: a failing one must not repeat at every start.
    // A restored copy holds data, so an empty database after it is worth telling.
    this.writeState({ hadData: onNextStart === 'restore' });
    const aside = fs.existsSync(this.database)
      ? path.join(this.newDamagedFolder(), DATABASE_DIR)
      : null;
    if (aside) fs.renameSync(this.database, aside);
    if (onNextStart === 'start-empty' || !restoreFrom) return;
    try {
      copyTree(restoreFrom, this.database);
    } catch (err) {
      fs.rmSync(this.database, { recursive: true, force: true });
      if (aside) fs.renameSync(aside, this.database);
      throw err;
    }
  }

  private setLostDataAside(): void {
    const folder = this.newDamagedFolder();
    if (fs.existsSync(this.latest)) fs.renameSync(this.latest, path.join(folder, DATABASE_DIR));
    // Moved too, or the next start would replace the last good copy with an empty one.
    this.copy = path.join(folder, GOOD_IN_DAMAGED);
    if (fs.existsSync(this.good)) fs.renameSync(this.good, this.copy);
    this.writeState({ hadData: false });
    this.problem = { kind: 'lost', folder, ...this.copyInfo(this.copy) };
  }

  private newDamagedFolder(): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const folder = path.join(this.userData, `${DAMAGED_PREFIX}${stamp}`);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  private copyInfo(copy: string): { copyMadeAt?: string } {
    try {
      return { copyMadeAt: fs.statSync(copy).mtime.toISOString() };
    } catch {
      return {};
    }
  }

  private readState(): State {
    try {
      return StateSchema.parse(JSON.parse(fs.readFileSync(this.statePath, 'utf8')));
    } catch {
      return { hadData: false };
    }
  }

  private writeState(state: State): void {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true, mode: 0o700 });
    const temp = `${this.statePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(temp, this.statePath);
  }

  private attempt(what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      log.warn('saved-data step failed', {
        what,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
