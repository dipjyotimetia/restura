# Store organization

- `src/store/`: cross-cutting state used by multiple features. Persisted:
  `useCollectionStore`, `useEnvironmentStore`, `useGlobalsStore`,
  `useSettingsStore`, `useHistoryStore`, `useRequestStore`, `useConsoleStore`,
  `useWorkflowStore`, `useFileCollectionStore`, `useGraphQLSchemaStore`,
  `useProtoRegistryStore`, `useCollectionRunStore`. In-memory only, not
  persisted: `useStreamTimelineStore` (the unified streaming timeline, a
  capped ring flushed on a timer), `useLoadTestStore` (recent load-test runs),
  `useMockStore` (desktop mock-server status) and `useUiStore` (transient
  cross-component UI state). Helpers live beside them: `selectors.ts`,
  `fileReloadGuard.ts` and `lib/`.
- `src/features/<x>/store/`: protocol- or feature-specific state
  (`useCookieStore` and `useActiveStreamStore` under http,
  `useGraphQLErrorStore` under graphql, `useWebSocketStore` under websocket,
  `useSocketIOStore` under socketio, `useSseStore` under sse, `useMcpStore` /
  `useMcpNotificationStore` / `useMcpClientRequestStore` under mcp,
  `useMcpServerRuntimeStore` under mcp-server, `useKafkaStore` under kafka,
  `useMqttStore` under mqtt, and `useAiLabStore` / `useAiLabUiStore` /
  `useEvalRunStore` / `useArenaStore` under ai-lab). The AI assistant keeps
  its store in `src/features/ai/store.ts`.

When adding a new persisted store, ask: "is this used outside the
feature folder?" If yes → `src/store/`. If no → feature-local.

Wire new persisted stores through `createPersistedStore`
(`src/lib/shared/persistence/`): it picks the Dexie adapter, runs versioned
migrations and quarantines rows that fail validation. Use the descriptor's
`wrapStorage` for write debouncing and `partialize` to persist data fields
only: list them explicitly rather than spreading `state`, and leave out
session-only runtime flags.
