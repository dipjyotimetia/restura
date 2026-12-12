#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * Build script that bundles the Postman-compatible library set into
 * stringified IIFE sources, then writes them as a single ESM module
 * (`bundle.generated.ts`) that the renderer can lazy-import.
 *
 * Each library is bundled with esbuild as an IIFE that attaches its
 * exports to `globalThis.__sandboxLib_<name>`. At runtime, the QuickJS
 * sandbox eval's all of these sources, then a `require(name)` shim
 * returns the corresponding global.
 *
 * Why IIFE strings (vs. ES modules): the QuickJS-emscripten runtime has
 * no ES-module loader. The only way to populate the sandbox is via
 * `vm.evalCode(source)`. Bundling each library to a single self-contained
 * IIFE means we don't have to recreate Node's module resolution inside
 * QuickJS — esbuild has already inlined every transitive dep.
 *
 * Invoked by:
 *   - The Vite plugin `scripts/vite-plugin-sandbox-libs.ts` at
 *     dev-server start and at `vite build`.
 *   - The CLI's prebuild step (`cli/package.json#scripts.prebuild`).
 *
 * Output: `shared/scripts/sandbox-libraries/bundle.generated.ts`
 * is gitignored — it's a build artifact regenerated on every build.
 */
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'shared/scripts/sandbox-libraries');
const outFile = path.join(outDir, 'bundle.generated.ts');

/**
 * Library manifest. The `entry` is the package name passed to esbuild;
 * `globalName` becomes the IIFE's window/global identifier. Postman's
 * library list (v12 sandbox reference):
 *   ajv, chai, cheerio, crypto-js, csv-parse/sync, lodash, moment,
 *   postman-collection, tv4, uuid, xml2js
 *
 * `csv-parse/sync` is the sub-entry Postman exposes (`csv-parse/lib/sync`
 * in the old API; modern csv-parse uses `/sync`). xml2js uses `sax` which
 * pulls in a Node `stream` polyfill — esbuild's browser platform handles
 * the substitution via the `buffer` / `stream-browserify` shims when
 * available; we tolerate large output rather than chase micro-optimisations.
 */
const LIBRARIES = [
  { name: 'ajv', entry: 'ajv', globalName: '__sandboxLib_ajv' },
  { name: 'chai', entry: 'chai', globalName: '__sandboxLib_chai' },
  { name: 'cheerio', entry: 'cheerio', globalName: '__sandboxLib_cheerio' },
  { name: 'crypto-js', entry: 'crypto-js', globalName: '__sandboxLib_cryptojs' },
  { name: 'csv-parse/sync', entry: 'csv-parse/sync', globalName: '__sandboxLib_csvparse' },
  { name: 'lodash', entry: 'lodash', globalName: '__sandboxLib_lodash' },
  { name: 'moment', entry: 'moment', globalName: '__sandboxLib_moment' },
  {
    name: 'postman-collection',
    entry: 'postman-collection',
    globalName: '__sandboxLib_pmCollection',
  },
  { name: 'tv4', entry: 'tv4', globalName: '__sandboxLib_tv4' },
  { name: 'uuid', entry: 'uuid', globalName: '__sandboxLib_uuid' },
  { name: 'xml2js', entry: 'xml2js', globalName: '__sandboxLib_xml2js' },
];

const shimAliases = {
  fs: path.join(repoRoot, 'scripts/sandbox-shims/empty.js'),
  path: path.join(repoRoot, 'scripts/sandbox-shims/path.js'),
  stream: path.join(repoRoot, 'scripts/sandbox-shims/stream.js'),
  crypto: path.join(repoRoot, 'scripts/sandbox-shims/crypto.js'),
  timers: path.join(repoRoot, 'scripts/sandbox-shims/empty.js'),
  events: path.join(repoRoot, 'scripts/sandbox-shims/events.js'),
  string_decoder: path.join(repoRoot, 'scripts/sandbox-shims/string_decoder.js'),
  util: path.join(repoRoot, 'scripts/sandbox-shims/util.js'),
  buffer: path.join(repoRoot, 'scripts/sandbox-shims/buffer.js'),
};

/**
 * The sandbox prelude — Node-shim and ES2020 globals the libraries
 * assume exist. Runs *before* any library source. Kept tiny so it stays
 * readable, and inlined into the QuickJS sandbox via the same eval path
 * as the library sources.
 */
const PRELUDE = `
// Minimal Node-style globals the bundled libraries reach for. QuickJS is
// a clean ES2020 runtime — no process, no Buffer, no setImmediate. The
// libraries we ship (cheerio, xml2js, moment, csv-parse) probe for these
// during their UMD bootstrap and silently fall back if absent, but giving
// them harmless stubs avoids noisy first-load errors.
(function () {
  if (typeof globalThis.process === 'undefined') {
    globalThis.process = {
      env: {},
      nextTick: function (cb) { Promise.resolve().then(cb); },
      browser: true,
      version: '',
      versions: {},
      platform: 'browser'
    };
  }
  if (typeof globalThis.setImmediate === 'undefined') {
    globalThis.setImmediate = function (cb) {
      var args = Array.prototype.slice.call(arguments, 1);
      return setTimeout(function () { cb.apply(null, args); }, 0);
    };
  }
  if (typeof globalThis.clearImmediate === 'undefined') {
    globalThis.clearImmediate = function (h) { clearTimeout(h); };
  }
  if (typeof globalThis.global === 'undefined') {
    globalThis.global = globalThis;
  }
  // atob/btoa as proper top-level globals (Postman v12 exposes both).
  // QuickJS ships these natively in newer builds but not the WASM build
  // we use — implement against String.fromCharCode for portability.
  if (typeof globalThis.btoa === 'undefined') {
    globalThis.btoa = function (str) {
      var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
      var out = '';
      for (var i = 0; i < str.length;) {
        var c1 = str.charCodeAt(i++);
        var c2 = i < str.length ? str.charCodeAt(i++) : 0;
        var c3 = i < str.length ? str.charCodeAt(i++) : 0;
        out += chars[c1 >> 2];
        out += chars[((c1 & 3) << 4) | (c2 >> 4)];
        out += chars[((c2 & 0xf) << 2) | (c3 >> 6)];
        out += chars[c3 & 0x3f];
      }
      if (str.length % 3 === 1) out = out.slice(0, -2) + '==';
      else if (str.length % 3 === 2) out = out.slice(0, -1) + '=';
      return out;
    };
  }
  // Minimal EventTarget shim — chai's runtime probes for it during
  // module-init to decide whether it can use real DOM event dispatch.
  // The empty class lets the typeof check resolve to 'function' without
  // wiring an actual event loop.
  if (typeof globalThis.EventTarget === 'undefined') {
    globalThis.EventTarget = function () {};
    globalThis.EventTarget.prototype.addEventListener = function () {};
    globalThis.EventTarget.prototype.removeEventListener = function () {};
    globalThis.EventTarget.prototype.dispatchEvent = function () { return false; };
  }
  if (typeof globalThis.Event === 'undefined') {
    globalThis.Event = function (type, init) {
      this.type = type;
      this.bubbles = !!(init && init.bubbles);
      this.cancelable = !!(init && init.cancelable);
    };
  }
  // csv-parse and a few other libs reach for the global \`Buffer\` (Node
  // legacy). Bridge to a minimal Uint8Array facade — the only methods
  // they actually call are isBuffer / from / byteLength.
  if (typeof globalThis.Buffer === 'undefined') {
    globalThis.Buffer = {
      isBuffer: function (v) { return v && typeof v === 'object' && v.byteLength !== undefined && v.constructor && v.constructor.name && /Array$/.test(v.constructor.name); },
      from: function (data) {
        if (typeof data === 'string') {
          var arr = new Uint8Array(data.length);
          for (var i = 0; i < data.length; i++) arr[i] = data.charCodeAt(i) & 0xff;
          return arr;
        }
        return new Uint8Array(data || 0);
      },
      alloc: function (n) { return new Uint8Array(n); },
      byteLength: function (s) { return typeof s === 'string' ? s.length : (s && s.byteLength) || 0; }
    };
  }
  // Other DOM-ish globals chai / moment / xml2js may probe. Empty stubs
  // are enough — the libraries fall back to non-DOM code paths when these
  // exist but behave as no-ops.
  if (typeof globalThis.MessageChannel === 'undefined') {
    globalThis.MessageChannel = function () { return { port1: {}, port2: {} }; };
  }
  if (typeof globalThis.queueMicrotask === 'undefined') {
    globalThis.queueMicrotask = function (cb) { Promise.resolve().then(cb); };
  }
  // Minimal Web Crypto shim — uuid@latest probes for crypto.getRandomValues
  // / crypto.randomUUID. We back both with Math.random — adequate for the
  // sandboxed script use case (Postman scripts that generate IDs don't
  // require cryptographic randomness).
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.getRandomValues) {
    globalThis.crypto = globalThis.crypto || {};
    globalThis.crypto.getRandomValues = function (arr) {
      for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
      return arr;
    };
    globalThis.crypto.randomUUID = function () {
      var t = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
      return t.replace(/[xy]/g, function (c) {
        var r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      });
    };
  }
  if (typeof globalThis.atob === 'undefined') {
    globalThis.atob = function (str) {
      var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      var s = String(str).replace(/=+$/, '');
      var out = '';
      for (var i = 0; i < s.length;) {
        var b1 = chars.indexOf(s[i++]);
        var b2 = i < s.length ? chars.indexOf(s[i++]) : -1;
        var b3 = i < s.length ? chars.indexOf(s[i++]) : -1;
        var b4 = i < s.length ? chars.indexOf(s[i++]) : -1;
        if (b2 >= 0) out += String.fromCharCode((b1 << 2) | (b2 >> 4));
        if (b3 >= 0) out += String.fromCharCode(((b2 & 0xf) << 4) | (b3 >> 2));
        if (b4 >= 0) out += String.fromCharCode(((b3 & 3) << 6) | b4);
      }
      return out;
    };
  }
})();
`;

async function bundleOne({ name, entry, globalName }) {
  try {
    const result = await esbuild.build({
      stdin: {
        contents: `module.exports = require(${JSON.stringify(entry)});`,
        resolveDir: repoRoot,
        loader: 'js',
      },
      bundle: true,
      format: 'iife',
      globalName,
      platform: 'browser',
      target: 'es2020',
      minify: true,
      write: false,
      legalComments: 'none',
      // Provide browser-friendly defaults for Node-only modules; libraries
      // that genuinely need fs/net will fail at runtime, which is the
      // intended sandbox behaviour.
      define: {
        'process.env.NODE_ENV': '"production"',
        global: 'globalThis',
      },
      // The 'sax' dependency that xml2js drags in references 'stream' /
      // 'string_decoder' / 'buffer'. Use external='*' would defeat the
      // bundle; instead, let esbuild substitute browser-empty shims.
      alias: shimAliases,
    });
    const code = result.outputFiles?.[0]?.text ?? '';
    if (!code) {
      throw new Error(`empty output for ${name}`);
    }
    return code;
  } catch (err) {
    // Re-throw with library context so the build log points at the right
    // missing dep / shim.
    err.message = `[sandbox-libs] failed to bundle ${name}: ${err.message}`;
    throw err;
  }
}

async function main() {
  for (const shim of new Set(Object.values(shimAliases))) {
    if (!existsSync(shim)) throw new Error(`Missing sandbox shim: ${shim}`);
  }
  await mkdir(outDir, { recursive: true });

  /** @type {Record<string, string>} */
  const sources = {};
  for (const lib of LIBRARIES) {
    process.stdout.write(`[sandbox-libs] bundling ${lib.name}... `);
    try {
      const code = await bundleOne(lib);
      sources[lib.name] = code;
      process.stdout.write(`ok (${(code.length / 1024).toFixed(1)}KB)\n`);
    } catch (err) {
      // Bundling failures for an individual library are surfaced loudly
      // but don't abort the whole build — the sandbox treats absent libs
      // as "not available" and the require() shim throws at call time.
      process.stdout.write(`FAILED\n`);
      console.error(err.message);
      sources[lib.name] = `/* not bundled: ${(err.message || '').replace(/\*\//g, '* /')} */`;
    }
  }

  // Write the generated module. We embed the prelude separately so the
  // executor can choose when (and only once) to eval it. Sources are
  // stored as `Record<string, string>` with the original Postman library
  // names as keys ('csv-parse/sync', 'crypto-js', etc.).
  const tsHeader =
    '// AUTO-GENERATED by scripts/build-sandbox-libs.mjs. DO NOT EDIT BY HAND.\n' +
    '// Re-run `npm run build:sandbox-libs` to regenerate.\n' +
    '/* biome-ignore-all lint */\n' +
    '\n';
  const body =
    `export const SANDBOX_PRELUDE = ${JSON.stringify(PRELUDE)};\n\n` +
    `export const LIBRARY_SOURCES: Record<string, string> = ${JSON.stringify(sources, null, 0)};\n\n` +
    `export const LIBRARY_GLOBAL_NAMES: Record<string, string> = ${JSON.stringify(
      Object.fromEntries(LIBRARIES.map((l) => [l.name, l.globalName])),
      null,
      0
    )};\n`;

  await writeFile(outFile, tsHeader + body);
  process.stdout.write(`[sandbox-libs] wrote ${path.relative(repoRoot, outFile)}\n`);

  // Sanity: surface the total bundle size so the dev knows how big the
  // lazy chunk is. ~200KB gzipped is the budget we set in the plan.
  const totalRaw = Object.values(sources).reduce((a, b) => a + b.length, 0);
  process.stdout.write(
    `[sandbox-libs] total ${(totalRaw / 1024).toFixed(1)}KB raw across ${LIBRARIES.length} libs\n`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
// readFile imported above for future incremental-build use (manifest hash).
void readFile;
