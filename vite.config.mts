import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import { realpathSync } from 'node:fs';
import path from 'path';
import { rendererStartupReport } from './scripts/renderer-startup.mts';
import { sandboxLibsPlugin } from './scripts/vite-plugin-sandbox-libs';
import { webLandingPlugin } from './scripts/vite-plugin-web-landing';

const isElectronBuild = process.env.VITE_IS_ELECTRON_BUILD === 'true';

// The packaged Electron renderer loads over file://, where Electron's
// `onHeadersReceived` CSP (electron/main/main.ts) is not guaranteed to apply to
// the main-frame document across versions. Inject a `<meta>` CSP fallback into
// the built index.html so a policy is ALWAYS enforced on the renderer. It
// mirrors the header policy exactly, so when the header does apply the two are
// an identical intersection (no behavior delta); `frame-ancestors` is omitted
// because meta CSP ignores it (header-only) and a top-level desktop window is
// never framed. Electron-build-only — never injected for web/dev (would break
// Vite HMR's ws://localhost + inline dev scripts).
// Keep in sync with the header CSP in electron/main/main.ts
// (setupContentSecurityPolicy) — the two policies must stay identical.
const ELECTRON_RENDERER_CSP = [
  "default-src 'self' file:",
  // sha256 = index.html's no-flash theme script (see security-hardening.test.ts).
  "script-src 'self' file: 'wasm-unsafe-eval' 'sha256-U5EOdU33K/f6G+BZlSv0efXEGlGSc66ZXxpGXfAM1Ec='",
  "style-src 'self' 'unsafe-inline' file:",
  "img-src 'self' data: file: https:",
  "font-src 'self' data: file:",
  "connect-src 'self' https: wss:",
  // Monaco workers are Vite `?worker` chunks loaded same-origin
  // (src/lib/shared/monaco-setup.ts) — no blob: needed.
  "worker-src 'self' file:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function electronCspMetaPlugin(): Plugin {
  return {
    name: 'restura-electron-csp-meta',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: ELECTRON_RENDERER_CSP },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}
// Self-hosted Docker build: emit a plain SPA bundle and skip the Cloudflare
// plugin (no Worker is bundled here; the Node entry at `worker/node-entry.ts`
// is built separately and serves the SPA + /api).
const isDockerBuild = process.env.VITE_IS_DOCKER_BUILD === 'true';
const skipCloudflare = isElectronBuild || isDockerBuild;
// Worktrees commonly symlink node_modules to the primary checkout. Vite resolves
// symlinks before applying server.fs.allow, so permit the canonical dependency
// directory as well as this worktree's root for dev and Playwright runs.
const resolvedNodeModules = realpathSync(path.resolve(__dirname, 'node_modules'));

export default defineConfig({
  plugins: [
    sandboxLibsPlugin(),
    rendererStartupReport(),
    react(),
    tailwind(),
    ...(isElectronBuild ? [electronCspMetaPlugin()] : []),
    // The Cloudflare Pages build (restura.dev) serves a landing page at `/`
    // and the app at `/app/`; Electron and self-host keep the app at `/`.
    ...(skipCloudflare ? [] : [cloudflare(), webLandingPlugin()]),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './shared'),
      // Monaco 0.56's package export patterns do not correctly map its
      // `esm/vs/*` deep imports. Resolve the actual ESM directory so Rolldown
      // can bundle the explicit `.js` entrypoints used by monaco-setup.
      'monaco-editor/esm/vs': path.resolve(__dirname, './node_modules/monaco-editor/esm/vs'),
      // `@usebruno/lang` does `const ohm = require('ohm-js'); ohm.grammar(...)`.
      // ohm-js's ESM build (`module: dist/ohm.esm.js`) exports `ohm` as the
      // default export, so Vite's ESM interop hands back `{ default, extras }`
      // and `.grammar` is undefined. Pin to the CJS entry — Vite's CJS plugin
      // unwraps `module.exports = ohm` correctly.
      'ohm-js': path.resolve(__dirname, './node_modules/ohm-js/index.js'),
      // Vite (+ the Cloudflare plugin) externalises the bare `buffer` import
      // because it's a Node built-in. swagger-parser needs the polyfill at
      // runtime to dereference $refs. Force-resolve to the npm `buffer`
      // package so `import { Buffer } from 'buffer'` works in the renderer.
      //
      buffer: path.resolve(__dirname, './node_modules/buffer/index.js'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      allow: [__dirname, resolvedNodeModules],
    },
  },
  build: {
    outDir: 'dist/web',
    assetsDir: 'assets',
    // Electron prod builds emit *hidden* source maps (no `sourceMappingURL`
    // comment in the shipped JS) so Sentry can symbolicate crashes after a CI
    // upload, without leaking maps into the packaged app. electron-builder
    // excludes the *.map files from the asar (see electron-builder.json).
    sourcemap: isElectronBuild ? 'hidden' : process.env.NODE_ENV === 'production' ? false : true,
    // Web floor: jsonpath-plus 11 ships RegExp `v`-flag literals, which esbuild
    // can't down-level, so browsers below this baseline would throw at parse.
    target: isElectronBuild ? 'esnext' : ['chrome112', 'edge112', 'firefox116', 'safari17'],
    // Split the large, stable vendor libraries that sit in the *eager* import
    // graph (the renderer entry) into their own chunks. On desktop the renderer
    // loads from file://, so this isn't about network parallelism — it lets
    // V8's code cache reuse these chunks' compiled bytecode across app-version
    // bumps (our app code changes; React/Radix/etc. don't), and keeps the entry
    // chunk itself smaller to parse on a cold start.
    //
    // Scoped to the SPA builds where the Cloudflare plugin is absent (Electron +
    // self-hosted Docker). The Cloudflare web build keeps Vite's default
    // chunking so we don't perturb the separately-deployed Worker bundle.
    //
    // Only libraries known to be in the eager graph are bucketed here. Heavy
    // libs that are already isolated behind dynamic import() — monaco-editor,
    // @xyflow/react, quickjs-emscripten — are deliberately
    // left to Vite's default splitting so they stay lazily loaded.
    ...(skipCloudflare && {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            // React core only — the `[\\/]…[\\/]` boundaries match these exact
            // package dirs. Other `react-*` libs deliberately fall through to
            // Vite's default splitting; they're small or already route-lazy, so
            // bucketing them here would buy nothing.
            if (
              /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(
                id
              )
            ) {
              return 'vendor-react';
            }
            if (id.includes('/node_modules/@radix-ui/')) return 'vendor-radix';
            if (
              id.includes('/node_modules/framer-motion/') ||
              id.includes('/node_modules/motion-dom/') ||
              id.includes('/node_modules/motion-utils/')
            ) {
              return 'vendor-motion';
            }
            if (id.includes('/node_modules/zod/')) return 'vendor-zod';
            return undefined;
          },
        },
      },
    }),
  },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(process.env.npm_package_version || '0.1.0'),
    // Surfaced by the Worker's /health endpoint (worker/app.ts:VERSION).
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version || '0.1.0'),
    'import.meta.env.VITE_IS_ELECTRON_BUILD': JSON.stringify(isElectronBuild ? 'true' : 'false'),
    'import.meta.env.VITE_IS_DOCKER_BUILD': JSON.stringify(isDockerBuild ? 'true' : 'false'),
    // Echo-server URL overrides for self-hosted deployments that can't reach
    // the public `echo.restura.dev`. Empty string at build time means the
    // renderer falls back to its compiled defaults (`echo-defaults.ts`).
    'import.meta.env.VITE_ECHO_HTTP_URL': JSON.stringify(process.env.VITE_ECHO_HTTP_URL ?? ''),
    'import.meta.env.VITE_ECHO_GRPC_URL': JSON.stringify(process.env.VITE_ECHO_GRPC_URL ?? ''),
    'import.meta.env.VITE_ECHO_GRAPHQL_URL': JSON.stringify(
      process.env.VITE_ECHO_GRAPHQL_URL ?? ''
    ),
    'import.meta.env.VITE_ECHO_WS_URL': JSON.stringify(process.env.VITE_ECHO_WS_URL ?? ''),
    'import.meta.env.VITE_ECHO_SSE_URL': JSON.stringify(process.env.VITE_ECHO_SSE_URL ?? ''),
    'import.meta.env.VITE_ECHO_SOCKETIO_URL': JSON.stringify(
      process.env.VITE_ECHO_SOCKETIO_URL ?? ''
    ),
    'import.meta.env.VITE_ECHO_MCP_URL': JSON.stringify(process.env.VITE_ECHO_MCP_URL ?? ''),
  },
  ...(isElectronBuild && { base: './' }),
  optimizeDeps: {
    // Monaco's `?worker` imports must reach Vite's worker plugin unchanged.
    // Prebundling its ESM worker modules turns them into ordinary modules and
    // drops the default Worker-constructor export used by monaco-setup.
    exclude: ['monaco-editor', 'quickjs-emscripten'],
  },
});
