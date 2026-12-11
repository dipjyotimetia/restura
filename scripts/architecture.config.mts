import type { ForbiddenConfigKey } from './architecture-config-keys.mts';
import type { IpcTriplePolicy } from './architecture-ipc.mts';
import type { ArchitecturePolicy } from './architecture-policy.mts';

export const architecturePolicy: ArchitecturePolicy = {
  zones: [
    { name: 'shared', root: 'shared/' },
    { name: 'renderer', root: 'src/' },
    { name: 'worker', root: 'worker/' },
    { name: 'electron-main', root: 'electron/main/' },
    { name: 'electron-shared', root: 'electron/shared/' },
    { name: 'electron-types', root: 'electron/types/' },
    { name: 'cli', root: 'cli/src/' },
    { name: 'extensions', root: 'extension/' },
    { name: 'echo', root: 'echo/' },
    { name: 'echo-local', root: 'echo-local/' },
    { name: 'tooling', root: 'scripts/' },
  ],
  forbiddenDependencies: [
    { from: 'shared', to: 'renderer' },
    { from: 'shared', to: 'worker' },
    { from: 'shared', to: 'electron-main' },
    { from: 'shared', to: 'cli' },
    { from: 'shared', to: 'extensions' },
    { from: 'shared', to: 'electron-types' },
    { from: 'shared', to: 'echo' },
    { from: 'shared', to: 'echo-local' },
    { from: 'shared', to: 'tooling' },
    { from: 'worker', to: 'renderer' },
    { from: 'worker', to: 'electron-main' },
    // The Worker is never bundled into Electron or the CLI (CLAUDE.md invariant).
    { from: 'electron-main', to: 'worker' },
    { from: 'cli', to: 'worker' },
    { from: 'renderer', to: 'worker' },
    { from: 'renderer', to: 'electron-main' },
    { from: 'electron-main', to: 'renderer' },
    { from: 'electron-shared', to: 'renderer' },
    { from: 'electron-shared', to: 'worker' },
    { from: 'electron-shared', to: 'electron-main' },
    { from: 'electron-shared', to: 'electron-types' },
    { from: 'electron-shared', to: 'cli' },
    { from: 'electron-shared', to: 'extensions' },
    { from: 'electron-shared', to: 'echo' },
    { from: 'electron-shared', to: 'echo-local' },
    { from: 'electron-shared', to: 'tooling' },
    { from: 'electron-types', to: 'renderer' },
    { from: 'electron-types', to: 'worker' },
    { from: 'electron-types', to: 'electron-main' },
    { from: 'electron-types', to: 'cli' },
    { from: 'electron-types', to: 'extensions' },
    { from: 'cli', to: 'renderer' },
    { from: 'extensions', to: 'renderer' },
    { from: 'echo', to: 'renderer' },
    { from: 'echo-local', to: 'renderer' },
  ],
  allowedDependencies: [],
  // New and split-out production files stay under 600 lines (lowered from 800,
  // 2026-12-11). Every file that was already larger is pinned below at its size
  // on that day: its cap may only go down (`npm run architecture:tighten`), and
  // the entry goes once the file fits under 600. See ADR 0028.
  maxNewProductionFileLines: 600,
  grandfatheredFileLines: {
    'cli/src/runner/collectionLoader.ts': 756,
    'cli/src/runner/runner.ts': 719,
    'electron/main/handlers/git-handler.ts': 730,
    'electron/main/handlers/git-sync-handler.ts': 795,
    'electron/main/handlers/grpc-connect.ts': 673,
    'electron/main/handlers/grpc-handler.ts': 800,
    'electron/main/handlers/http-handler.ts': 840,
    'electron/main/handlers/kafka-handler.ts': 653,
    'electron/main/handlers/mcp-handler.ts': 627,
    'electron/main/handlers/mqtt-handler.ts': 648,
    'electron/main/handlers/sync-handler.ts': 686,
    'electron/main/ipc/validators/core.ts': 704,
    'electron/main/ipc/validators/kafka.ts': 976,
    'electron/main/storage/collection-folder-sync.ts': 782,
    'electron/main/storage/collection-manager.ts': 783,
    'electron/main/storage/file-operations.ts': 623,
    'electron/types/api/integrations.ts': 736,
    'shared/agent-lab/runner.ts': 630,
    'shared/collections/postman/text-redaction.ts': 609,
    'shared/opencollection/from-internal.ts': 712,
    'shared/opencollection/to-internal.ts': 797,
    'shared/protocol/grpc-proto-compiler.ts': 688,
    'shared/protocol/http-proxy.ts': 751,
    'shared/protocol/mcp-conformance.ts': 691,
    'shared/scripts/script-executor.ts': 1_184,
    'shared/secrets/collection-redaction.ts': 607,
    'shared/sync/engine.ts': 677,
    'src/components/shared/CommandPalette.tsx': 772,
    'src/components/shared/ImportDialog.tsx': 800,
    'src/components/shared/ResponseViewer.tsx': 773,
    'src/components/shared/TabBar.tsx': 774,
    'src/features/ai-lab/components/AgentWorkbench.tsx': 743,
    'src/features/ai-lab/components/DatasetEditor.tsx': 646,
    'src/features/ai-lab/store/useAiLabStore.ts': 618,
    'src/features/ai/components/ChatPanel.tsx': 675,
    'src/features/collections/components/CollectionTree.tsx': 750,
    'src/features/collections/components/Sidebar.tsx': 799,
    'src/features/collections/lib/collectionRunner.ts': 602,
    'src/features/collections/lib/exporters.ts': 731,
    'src/features/collections/lib/importers/bruno.ts': 740,
    'src/features/collections/lib/importers/curl.ts': 750,
    'src/features/collections/lib/importers/hoppscotch.ts': 702,
    'src/features/collections/lib/importers/insomnia.ts': 679,
    'src/features/collections/lib/importers/openapi.ts': 716,
    'src/features/environments/components/EnvironmentManager.tsx': 783,
    'src/features/graphql/components/GraphQLRequestBuilder.tsx': 778,
    'src/features/grpc/components/GrpcRequestBuilder.tsx': 794,
    'src/features/grpc/lib/grpcClient.ts': 731,
    'src/features/grpc/lib/grpcStreamingClient.ts': 764,
    'src/features/http/components/RequestSettingsEditor.tsx': 677,
    'src/features/http/hooks/useHttpRequestPage.ts': 800,
    'src/features/http/lib/requestExecutor.ts': 728,
    'src/features/kafka/components/KafkaProducerPanel.tsx': 605,
    'src/features/kafka/lib/kafkaManager.ts': 751,
    'src/features/kafka/store/useKafkaStore.ts': 760,
    'src/features/mcp/components/McpInvokeForm.tsx': 649,
    'src/features/mcp/components/McpRequestBuilder.tsx': 683,
    'src/features/mqtt/components/MqttClient.tsx': 640,
    'src/features/mqtt/components/MqttConnectionForm.tsx': 609,
    'src/features/mqtt/lib/mqttManager.ts': 713,
    'src/features/socketio/components/SocketIOClient.tsx': 750,
    'src/features/socketio/lib/socketioManager.ts': 700,
    'src/features/sync/s3SyncService.ts': 786,
    'src/features/websocket/components/WebSocketClient.tsx': 750,
    'src/features/websocket/lib/websocketManager.ts': 714,
    'src/features/workflows/components/WorkflowCanvas.tsx': 712,
    'src/lib/shared/dexie-storage.ts': 777,
    'src/lib/shared/store-validators.ts': 729,
    'src/routes/index.tsx': 725,
    'src/store/useConsoleStore.ts': 732,
    'src/store/useFileCollectionStore.ts': 791,
    'src/store/useRequestStore.ts': 750,
  },
  // Type scale (UI/UX Phase 6): sizes come from the text-sp-* tokens, 11px
  // minimum. Both counts may only go down.
  sourcePatternRatchets: [
    {
      name: 'arbitrary pixel font sizes (text-[Npx])',
      pathPrefix: 'src/',
      extension: '.tsx',
      pattern: String.raw`\btext-\[\d+(?:\.\d+)?px\]`,
      max: 14,
    },
    {
      name: 'sub-11px type tokens (text-sp-9 / text-sp-10 / text-sp-10-5)',
      pathPrefix: 'src/',
      extension: '.tsx',
      pattern: String.raw`\btext-sp-(?:9|10)(?:-5)?\b`,
      max: 91,
    },
    // UX review 2026-12-05: colours come from semantic tokens (success /
    // warning / danger / info, method-*, proto-*), never raw Tailwind palette
    // hues, so light and dark themes and contrast tests cover every surface.
    // The remainder are decorative accents (onboarding icons, favourite star);
    // the count may only go down.
    {
      name: 'raw Tailwind palette hue classes (use semantic colour tokens)',
      pathPrefix: 'src/',
      extension: '.tsx',
      pattern: String.raw`\b(?:text|bg|border|ring|fill|stroke|from|to|via|outline|divide|shadow|decoration|accent|caret)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b`,
      max: 5,
    },
    // RS-05: a persisted store gets its Dexie adapter, versioned migration
    // steps, quarantine and merge gate from createPersistedStore
    // (src/lib/shared/persistence/). Looking up `dexieStorageAdapters.<table>()`
    // outside the factory means a hand-written zustand persist() block with a
    // monolithic migrate. Every store is on the factory; keep it at zero.
    {
      name: 'hand-wired persist storage (dexieStorageAdapters.<table>() outside createPersistedStore)',
      pathPrefix: 'src/',
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\bdexieStorageAdapters\.[A-Za-z]+\(`,
      max: 0,
      hint: 'persist(..., createPersistedStore<State>({ store, persistName, version, steps })) from src/lib/shared/persistence/createPersistedStore.ts',
    },
    // CLAUDE.md "Secrets": no new persistence through window.localStorage —
    // stores persist via Dexie (web) / encrypted electron-store (desktop).
    // Counts direct member/index access and `window.`/`globalThis.` value
    // references (comments included, so the cap is stable); may only go down.
    {
      name: 'direct localStorage access (renderer/shared)',
      pathPrefix: ['src/', 'shared/'],
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\b(?:window|globalThis|self)\.localStorage\b|\blocalStorage\s*(?:\??\.(?=[A-Za-z_$])|\[)`,
      max: 11,
      hint: 'persist through a Dexie-backed store (web) / secureStorage → encrypted electron-store (desktop), validated by Zod',
    },
    // CLAUDE.md "Electron main": IPC input is validated by a Zod schema via
    // createValidatedHandler / createValidatedListener. Counts handlers
    // registered as an inline function (no validating wrapper); may only go down.
    {
      name: 'inline ipcMain handlers without a createValidated* wrapper',
      pathPrefix: 'electron/main/',
      extension: '.ts',
      pattern: String.raw`\bipcMain\.(?:handle|on)\(\s*[\w.]+,\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=]*)?=>|\w+\s*=>)`,
      max: 22,
      hint: 'wrap the handler in createValidatedHandler/createValidatedListener with a Zod schema from electron/main/ipc/validators/',
    },
    // Per-connection IPC event channels are named once, in electron/shared/channels.
    // A hand-typed `sse:event:${id}` in the renderer silently stops matching when a
    // channel is renamed. May only go down.
    {
      name: 'hand-typed IPC event channels in the renderer',
      pathPrefix: 'src/',
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\x60(?:sse|ws|grpc|mcp|socketio|kafka|mqtt):(?:[a-z-]+:)?\$\{`,
      max: 1,
      hint: 'use eventChannel(EVENT_PREFIX.<protocol>.<kind>, id) from electron/shared/channels',
    },
    // ADR 0012 / 0017: "can this platform do X?" is answered by the capability
    // registry (hasCapability() from src/lib/shared/capabilityHere.ts), so the
    // UI, the badges and docs/CAPABILITY_MATRIX.md agree. isElectron() is for
    // transport selection and preload-bridge plumbing only. Counts calls in
    // renderer production code (comments included, so the cap is stable),
    // excluding the definition in platform.ts; may only go down.
    {
      name: 'isElectron() calls in the renderer (ask the capability registry)',
      pathPrefix: 'src/',
      pathPattern: String.raw`^(?!src/lib/shared/platform\.ts$)`,
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\bisElectron\(`,
      max: 112,
      hint: "for a platform feature, add or reuse a row in src/lib/shared/capabilities/ and call hasCapability('<key>') from src/lib/shared/capabilityHere.ts; keep isElectron() for transport selection and preload-bridge plumbing",
    },
    // Ajv compiles validators with `new Function`, which the packaged Electron
    // renderer CSP blocks (no 'unsafe-eval', ADR-0026). src/ and shared/ run in
    // the renderer, so they must not import Ajv at all. Node-only code
    // (electron/main, cli, worker) may keep it.
    {
      name: 'Ajv imports in renderer-reachable code (src/ + shared/)',
      pathPrefix: ['src/', 'shared/'],
      extension: ['.ts', '.tsx'],
      pattern: String.raw`(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]ajv(?:-[\w-]+)?(?:/[^'"]*)?['"]`,
      max: 0,
      hint: 'use checkJsonSchema from shared/protocol/json-schema-check.ts (eval-free)',
    },
    // Security review rules that are plain source patterns. All are at zero; a new
    // occurrence needs a design change, not a higher cap.
    {
      name: "fetch redirect: 'follow' (SSRF guard is bypassed on the hop)",
      pathPrefix: ['src/', 'shared/', 'electron/main/', 'worker/', 'cli/src/'],
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\bredirect:\s*['"]follow['"]`,
      max: 0,
      hint: "use redirect: 'manual' and re-validate every hop with validateURL (shared/protocol/url-validation.ts)",
    },
    {
      name: 'dangerouslySetInnerHTML',
      pathPrefix: 'src/',
      extension: '.tsx',
      pattern: String.raw`\bdangerouslySetInnerHTML\b`,
      max: 0,
      hint: 'render untrusted HTML in the sandboxed response viewer iframe, never in the app DOM',
    },
    {
      name: 'shell execution (shell: true / execSync)',
      pathPrefix: ['src/', 'shared/', 'electron/main/', 'worker/', 'cli/src/'],
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\bshell:\s*true\b|\bexecSync\s*\(`,
      max: 0,
      hint: 'spawn with an argv array and no shell',
    },
    {
      name: 'dynamic code evaluation (new Function / node:vm)',
      pathPrefix: ['src/', 'shared/', 'electron/main/', 'worker/', 'cli/src/'],
      extension: ['.ts', '.tsx'],
      pattern: String.raw`\bnew\s+Function\s*\(|['"](?:node:)?vm['"]`,
      max: 0,
      hint: 'user scripts run only in the QuickJS sandbox (ADR-0015); the packaged CSP has no unsafe-eval',
    },
    {
      name: 'secret handles resolved in the preload bridge or channel registry',
      pathPrefix: ['electron/main/preload', 'electron/shared/'],
      extension: '.ts',
      pattern: String.raw`\bresolveSecretHandle\b`,
      max: 0,
      hint: 'resolve a SecretRef in the main-process handler that sends the request (ADR-0007)',
    },
    // electron-builder and tsc keep electron/main/'s layout, so a `__dirname`-relative
    // path only resolves in dev AND packaged builds from a file at the electron/main/ root.
    {
      name: '__dirname in electron/main/ subfolders',
      pathPrefix: 'electron/main/',
      pathPattern: '^electron/main/[^/]+/',
      extension: '.ts',
      pattern: String.raw`\b__dirname\b`,
      max: 0,
      hint: 'compute the path in a file at the electron/main/ root (see window-manager.ts) and pass it down',
    },
    // shared/ is the runtime-neutral floor: it runs in the browser, the Worker, Electron and
    // the CLI. Backend-only transports (sockets, TLS, undici, Electron) are injected by each
    // backend through its Fetcher, never imported here.
    {
      name: 'backend-only modules imported in shared/',
      pathPrefix: 'shared/',
      extension: ['.ts', '.tsx'],
      pattern: String.raw`(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](?:electron|undici|node:net|node:tls|net|tls)['"]`,
      max: 0,
      hint: 'keep the capability inside the backend fetcher closure (electron/main, worker, cli) and pass it into shared/ as a Fetcher',
    },
    // ipc-features.ts lists every startup feature; each start() require()s its handler so a
    // feature that is not started never loads. A value import at the top would load it anyway.
    {
      name: 'value imports in electron/main/lifecycle/ipc-features.ts',
      pathPrefix: 'electron/main/lifecycle/ipc-features.ts',
      extension: '.ts',
      pattern: String.raw`(?:^|\n)import\s+(?!type\b)`,
      max: 0,
      hint: "use `import type`, and require() the handler inside the feature's start()",
    },
  ],
};

/**
 * IPC triple (CLAUDE.md "Electron main"): every channel in the IPC registry
 * must be handled in Electron main and exposed by the preload bridge, and the
 * preload bridge must stay typed against ElectronAPI. Exceptions need a reason.
 */
export const ipcTriplePolicy: IpcTriplePolicy = {
  registryDir: 'electron/shared/channels/',
  mainRoot: 'electron/main/',
  preloadEntry: 'electron/main/preload.ts',
  preloadDir: 'electron/main/preload/',
  mainOnlyChannels: {},
  preloadOnlyChannels: {},
  // Same-file helpers that forward a parameter to ipcMain.handle/on or a
  // createValidated* wrapper are derived automatically; list only helpers
  // imported from another module here (name -> reason).
  registrationHelpers: {},
};

export const forbiddenConfigKeys: ForbiddenConfigKey[] = [
  {
    key: 'ALLOW_PRIVATE_IPS',
    filePattern: String.raw`(?:^|/)wrangler[^/]*\.(?:jsonc?|json5|toml)$`,
    reason:
      "it turns the SSRF guard off for every deployed request. Remove it — private targets are a self-host opt-in set in that deployment's own environment",
  },
  {
    key: 'DEV_BYPASS_AUTH',
    filePattern: String.raw`(?:^|/)wrangler[^/]*\.(?:jsonc?|json5|toml)$`,
    reason:
      'it disables Worker auth for every deployed request. Remove it — set DEV_BYPASS_AUTH=true only in the gitignored .dev.vars for local dev; production needs WORKER_PROXY_TOKEN or REQUIRE_CF_ACCESS=true',
  },
];
