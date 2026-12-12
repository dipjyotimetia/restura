import { describe, expect, it } from 'vitest';
import { type CliResolveEnv, resolveCliInvocation } from '../../src/workspace/cliInvocation';

const SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  ')',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ' +
    '"%_prog%"  "%dp0%\\node_modules\\restura-cli\\dist\\index.js" %*',
].join('\r\n');

function env(
  platform: NodeJS.Platform,
  files: Record<string, string>,
  pathEnv?: string
): CliResolveEnv {
  return {
    platform,
    pathEnv,
    exists: (p) => p in files,
    readText: (p) => files[p],
  };
}

describe('resolveCliInvocation', () => {
  it('keeps the configured command and the local .bin shim on POSIX', () => {
    const configured = resolveCliInvocation('/opt/restura', '/ws', env('linux', {}));
    expect(configured).toEqual({ command: '/opt/restura', args: [] });

    const localEnv = env('linux', { '/ws/node_modules/.bin/restura': '' });
    const local = resolveCliInvocation('', '/ws', localEnv);
    expect(local).toEqual({ command: '/ws/node_modules/.bin/restura', args: [] });

    const bare = resolveCliInvocation('', '/ws', env('darwin', {}));
    expect(bare).toEqual({ command: 'restura', args: [] });
  });

  it('runs a workspace install through Node on Windows, never the .cmd shim', () => {
    const files = {
      'C:\\ws\\node_modules\\restura-cli\\package.json': JSON.stringify({
        bin: { restura: './dist/index.js' },
      }),
      'C:\\ws\\node_modules\\restura-cli\\dist\\index.js': '',
      'C:\\ws\\node_modules\\.bin\\restura.cmd': SHIM,
    };
    const invocation = resolveCliInvocation('', 'C:\\ws', env('win32', files));
    expect(invocation).toEqual({
      command: 'node',
      args: ['C:\\ws\\node_modules\\restura-cli\\dist\\index.js'],
    });
  });

  it('finds a global install on PATH through its npm shim on Windows', () => {
    const files = {
      'C:\\npm\\restura.cmd': SHIM,
      'C:\\npm\\node.exe': '',
      'C:\\npm\\node_modules\\restura-cli\\dist\\index.js': '',
    };
    const pathEnv = 'C:\\Windows;"C:\\npm"';
    const invocation = resolveCliInvocation('', undefined, env('win32', files, pathEnv));
    expect(invocation).toEqual({
      command: 'C:\\npm\\node.exe',
      args: ['C:\\npm\\node_modules\\restura-cli\\dist\\index.js'],
    });
  });

  it('runs a configured .cmd shim or .js entry through Node on Windows', () => {
    const files = {
      'D:\\tools\\restura.cmd': SHIM,
      'D:\\tools\\node_modules\\restura-cli\\dist\\index.js': '',
    };
    const shimPath = 'D:\\tools\\restura.cmd';
    const fromShim = resolveCliInvocation(shimPath, undefined, env('win32', files));
    expect(fromShim).toEqual({
      command: 'node',
      args: ['D:\\tools\\node_modules\\restura-cli\\dist\\index.js'],
    });
    const fromJs = resolveCliInvocation('D:\\cli\\index.mjs', undefined, env('win32', {}));
    expect(fromJs).toEqual({ command: 'node', args: ['D:\\cli\\index.mjs'] });
  });

  it('falls back to the bare name when nothing is installed', () => {
    const fallback = resolveCliInvocation('', 'C:\\ws', env('win32', {}, 'C:\\Windows'));
    expect(fallback).toEqual({ command: 'restura', args: [] });
  });
});
