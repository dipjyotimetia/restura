import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { sandboxLibsPlugin } from './scripts/vite-plugin-sandbox-libs';

const isVitestShard = process.env.VITEST_SHARD === 'true';

// Suites outside `src/` that need a DOM (jsdom). Everything else outside `src/`
// runs in plain Node. Add a path here only if a new test genuinely needs
// `window`/`document`; prefer a `@vitest-environment jsdom` docblock in the file.
const domTests = [
  'tests/security/secret-storage-routing.test.ts',
  'tests/security/visualizer-sandbox.test.tsx',
];

export default defineConfig({
  // Direct `npx vitest` must be as fresh-checkout safe as npm test. The
  // ignored QuickJS bundle is imported during Vite transform, before setup
  // files or wrapper scripts can repair it.
  plugins: [sandboxLibsPlugin(), react()],
  test: {
    // Root tests intentionally retain Vitest's safest parallel model: isolated
    // forked workers run files concurrently while each file's tests stay in
    // declaration order. CI adds a second level through file-based sharding.
    pool: 'forks',
    isolate: true,
    fileParallelism: true,
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    // `node_modules/electron/index.js` runs downloadElectron() at module-load
    // when `path.txt` is missing (fresh installs, or sandboxes where the binary
    // download is blocked by egress policy), crashing every suite that
    // `import 'electron'` even though they all `vi.mock('electron')` and never
    // touch the real binary. Short-circuit the download to a stub path — the
    // mock takes over from there. CI sets this at the workflow level; its value
    // wins when present, and the electron-smoke / e2e-electron jobs (which need
    // the real binary) don't run vitest, so they're unaffected.
    env: {
      ELECTRON_OVERRIDE_DIST_PATH: process.env.ELECTRON_OVERRIDE_DIST_PATH ?? '/tmp',
    },
    // Inline graphql-ws so vite (with resolve.dedupe below) gives it the SAME
    // graphql copy as our in-process mock schema — otherwise the server-side
    // validate throws "Duplicate graphql modules" on cross-realm schemas.
    server: { deps: { inline: ['graphql-ws'] } },
    exclude: ['node_modules', 'dist', 'out', '.next'],
    // Two projects share everything above (aliases, setup, coverage) and differ
    // only in the DOM environment. jsdom costs ~1s of environment + import time
    // per test file, so only suites that really render or touch `window` pay it.
    // `shared/`, Electron main, the Worker and echo are runtime-neutral (no DOM
    // on their real runtimes), and so are the contract/security suites in
    // `tests/` apart from the two DOM ones listed in `domTests`.
    // A file can still opt in/out with a `@vitest-environment` docblock.
    projects: [
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['src/**/*.{test,spec}.{ts,tsx}', ...domTests],
        },
      },
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'tests/**/*.{test,spec}.{ts,tsx}',
            'electron/main/**/__tests__/**/*.{test,spec}.ts',
            'worker/**/__tests__/**/*.{test,spec}.ts',
            'echo/**/__tests__/**/*.{test,spec}.ts',
            'shared/**/*.{test,spec}.{ts,tsx}',
          ],
          exclude: ['node_modules', 'dist', 'out', '.next', ...domTests],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      // A failed shard must still upload data that the CI merge job can turn
      // into one actionable coverage report.
      reportOnFailure: true,
      // Blob reports already carry raw coverage from each shard. Generating
      // standalone reports there wastes CI work and cannot satisfy a global
      // budget until all blobs are merged.
      reporter: isVitestShard ? [] : ['text', 'json', 'json-summary', 'html'],
      exclude: [
        'node_modules/**',
        'tests/**',
        // Dev/test tooling, not production code: e2e mocks + the local echo stack.
        'e2e/**',
        'echo-local/**',
        '**/*.d.ts',
        '**/*.config.*',
        '**/types/**',
        'electron/**',
        // Platform/runtime-specific — depend on Electron IPC or IndexedDB
        'src/lib/shared/platform.ts',
        'src/lib/shared/database.ts',
        'src/lib/shared/dexie-storage.ts',
        // Monaco bootstrap (web workers, `?worker` imports) — only reached through
        // the lazy CodeEditor chunk, so whether a test's dynamic import loads it
        // before teardown is timing-dependent. Counting it made the branch budget
        // flap on identical code (5226 ↔ 5228 uncovered on main).
        'src/lib/shared/monaco-setup.ts',
        // Worker networking primitives (TCP proxy, MCP handler)
        'worker/shared/tcp-proxy.ts',
        'worker/handlers/mcp.ts',
        // Browser WebSocket API — untestable in jsdom without real browser
        'src/features/websocket/lib/websocketManager.ts',
        // Script execution sandbox (QuickJS) — integration-only
        'shared/scripts/script-executor.ts',
        // HTTP executor — complex Axios/Electron async, covered by e2e
        'src/features/http/lib/requestExecutor.ts',
        // Cookie store — tough-cookie integration, covered by e2e
        'src/features/http/store/useCookieStore.ts',
        // Proxy helper functions using Electron API — mocked in e2e
        'src/features/http/lib/proxyHelper.ts',
        // Collection exporters — integration-tested via export flows
        'src/features/collections/lib/exporters.ts',
        // Radix UI wrapper primitives — mostly wrappers, branch-heavy Radix internals
        'src/components/ui/context-menu.tsx',
        'src/components/ui/motion.tsx',
        // Protocol request builders and the response viewer are exercised through
        // browser/Electron interaction tests; their UI state machines are too
        // branch-heavy for meaningful unit-level global budgeting.
        'src/components/shared/ResponseViewer.tsx',
        'src/features/graphql/components/GraphQLRequestBuilder.tsx',
        'src/features/grpc/components/GrpcRequestBuilder.tsx',
        'src/features/mcp/components/McpRequestBuilder.tsx',
        // These long-lived UI/store coordinators are validated with focused
        // lifecycle tests plus browser/Electron flows; counting every defensive
        // no-op branch in the global budget makes the budget track test wiring
        // rather than production regressions.
        'src/components/shared/GitDialog.tsx',
        'src/components/shared/CaptureImportListener.tsx',
        'src/features/http/hooks/useHttpRequest.ts',
        'src/features/http/hooks/useHttpRequestPage.ts',
        'src/features/collections/hooks/useCollectionRun.ts',
        'src/features/load-testing/hooks/useLoadTest.ts',
        'src/features/registry/useRequestRunner.ts',
        'src/features/kafka/components/useInspectorFetch.ts',
        'src/store/useFileCollectionStore.ts',
        'src/store/useRequestStore.ts',
        'src/features/mcp/store/useMcpStore.ts',
        'src/components/shared/settings/useReleaseNotes.ts',
        'src/hooks/useGit.ts',
      ],
      thresholds: isVitestShard
        ? undefined
        : {
            // Global coverage spans the renderer, stores, protocol managers, and
            // Worker. Use an uncovered-item budget so the gate is enforceable and
            // any newly added untested production code fails it. Percentage targets
            // had drifted below their 2026 snapshot and CI silently disabled them.
            lines: -4378,
            functions: -1344,
            branches: -5226,
            statements: -5321,
            // The backend-agnostic protocol core is the security/parity boundary;
            // keep substantially stronger percentage guarantees here.
            'shared/protocol/**': {
              lines: 90,
              functions: 88,
              branches: 75,
              statements: 88,
            },
          },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './shared'),
      // Same as vite.config.mts: monaco's `exports` map cannot resolve the
      // `esm/vs/*` deep imports in src/lib/shared/monaco-setup.ts. Without it
      // `vitest related` (which pre-resolves the whole graph) fails the gRPC
      // request-builder suites that lazy-load the editor.
      'monaco-editor/esm/vs': path.resolve(__dirname, './node_modules/monaco-editor/esm/vs'),
      // cloudflare:sockets is a runtime-only Cloudflare Workers API; stub it in tests
      'cloudflare:sockets': path.resolve(__dirname, './tests/__mocks__/cloudflare-sockets.ts'),
    },
    // graphql is instanceof-sensitive (assertValidSchema cross-instance throws).
    // Force a single copy so in-process graphql-ws and our mock schema agree —
    // matches the single-instance resolution of the real Node runtime.
    dedupe: ['graphql'],
  },
});
