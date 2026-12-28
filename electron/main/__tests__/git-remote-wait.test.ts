import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitFetch } from '../handlers/git-handler';
import {
  cancelGitNetwork,
  normaliseGitError,
  setGitDirectoryAllowlist,
} from '../handlers/git-runtime';

let gitAvailable = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  gitAvailable = false;
}

describe.skipIf(!gitAvailable)('a remote that never answers', () => {
  let dir: string;
  let server: Server;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'restura-git-wait-'));
    // Accepts the connection and says nothing.
    server = createServer((socket) => socket.on('error', () => undefined));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['remote', 'add', 'origin', `https://127.0.0.1:${port}/a.git`], {
      cwd: dir,
    });
    setGitDirectoryAllowlist((candidate) => candidate === dir);
  });

  afterEach(() => {
    setGitDirectoryAllowlist(() => false);
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('can be stopped, and only while something waits for it', async () => {
    expect(cancelGitNetwork(dir)).toBe(false);
    const connected = new Promise<void>((resolve) => server.once('connection', () => resolve()));
    const fetched = gitFetch(dir).catch((error: unknown) => error);
    await connected;
    expect(cancelGitNetwork(dir)).toBe(true);
    await expect(fetched).resolves.toMatchObject({ code: 'cancelled' });
    expect(cancelGitNetwork(dir)).toBe(false);
  });

  it('refuses a folder that is not an open collection', () => {
    expect(() => cancelGitNetwork(`${dir}-other`)).toThrow(/not registered/);
  });
});

describe('normaliseGitError', () => {
  const raw = 'Command failed: /usr/bin/git -c core.fsmonitor= fetch --prune origin';
  const failure = (fields: object) => Object.assign(new Error(raw), fields);

  it.each([
    [{ killed: true, signal: 'SIGTERM' }, 'fetch', 'timeout', /did not finish answering within 60/],
    [{ killed: true, signal: 'SIGTERM' }, 'status', 'timeout', /longer than 15 seconds \(status\)/],
    [{ code: 'ABORT_ERR' }, 'push', 'cancelled', /Cancelled/],
    [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: 'x' }, 'diff', 'git-error', /too large/],
    [{ code: 1, stderr: 'fatal: no\n' }, 'fetch', 'git-error', /^fatal: no$/],
    [{ code: 1, stderr: '', stdout: 'nothing to commit' }, 'commit', 'git-error', /^nothing to/],
    [{ code: 128 }, 'fetch', 'git-error', /^git fetch failed \(128\)\.$/],
    [{ code: 128, stderr: 'fatal: not a git repository' }, 'status', 'not-a-repo', /repository/],
    [{ code: 'ENOENT' }, 'status', 'git-missing', /not installed/],
  ])('says what happened, never the command line: %o', (fields, command, code, message) => {
    const error = normaliseGitError(failure(fields), tmpdir(), command);
    expect(error.code).toBe(code);
    expect(error.message).toMatch(message);
    expect(error.message).not.toContain('core.fsmonitor');
  });

  it('tells a missing folder from missing Git, and passes on anything else', () => {
    expect(normaliseGitError(failure({ code: 'ENOENT' }), '/no/such', 'status').code).toBe(
      'directory-missing'
    );
    expect(normaliseGitError('odd', '/', 'status').message).toBe('odd');
  });
});
