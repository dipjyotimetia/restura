import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALL_IPC_CHANNELS,
  CHANNEL_PREFIXES,
  EVENT,
  EVENT_PREFIX,
  IPC,
  VALID_EVENT_CHANNELS,
} from '../../shared/channels';

function flatten(value: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value === 'string') {
    out[prefix] = value;
    return out;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    Object.assign(out, flatten(child, prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

// Regression guard for the per-area split of the IPC channel registry. The
// inline snapshot was recorded against the single-file registry before the
// split: same group keys, same order, same channel strings.
describe('IPC channel registry shape', () => {
  it('keeps the full flattened channel map', () => {
    expect(
      flatten({ IPC, EVENT, EVENT_PREFIX, CHANNEL_PREFIXES, VALID_EVENT_CHANNELS })
    ).toMatchInlineSnapshot(`
      {
        "CHANNEL_PREFIXES.grpc": "grpc:",
        "CHANNEL_PREFIXES.kafka": "kafka:",
        "CHANNEL_PREFIXES.mcp": "mcp:",
        "CHANNEL_PREFIXES.mqtt": "mqtt:",
        "CHANNEL_PREFIXES.socketio": "socketio:",
        "CHANNEL_PREFIXES.sse": "sse:",
        "CHANNEL_PREFIXES.ws": "ws:",
        "EVENT.captureReceived": "capture-bridge:received",
        "EVENT.collectionFileChanged": "collection:file-changed",
        "EVENT.collectionSyncConflicts": "collection:sync-conflicts",
        "EVENT.deepLink": "deep-link:received",
        "EVENT.httpDownloadProgress": "http:downloadProgress",
        "EVENT.mcpControlToolCall": "mcp-control:tool-call",
        "EVENT.mcpControlToolCancelled": "mcp-control:tool-cancelled",
        "EVENT.quitRequest": "quit:request",
        "EVENT.updaterStatus": "updater:status",
        "EVENT_PREFIX.ai.chunk": "ai:chat:chunk:",
        "EVENT_PREFIX.ai.end": "ai:chat:end:",
        "EVENT_PREFIX.aiLab.chunk": "ai-lab:chunk:",
        "EVENT_PREFIX.aiLab.end": "ai-lab:end:",
        "EVENT_PREFIX.grpc.data": "grpc:data:",
        "EVENT_PREFIX.grpc.error": "grpc:error:",
        "EVENT_PREFIX.grpc.status": "grpc:status:",
        "EVENT_PREFIX.kafka.close": "kafka:close:",
        "EVENT_PREFIX.kafka.connected": "kafka:connected:",
        "EVENT_PREFIX.kafka.consumerClosed": "kafka:consumer-closed:",
        "EVENT_PREFIX.kafka.consumerLag": "kafka:consumer-lag:",
        "EVENT_PREFIX.kafka.consumerStatus": "kafka:consumer-status:",
        "EVENT_PREFIX.kafka.error": "kafka:error:",
        "EVENT_PREFIX.kafka.message": "kafka:message:",
        "EVENT_PREFIX.mcp.clientRequest": "mcp:client-request:",
        "EVENT_PREFIX.mcp.clientRequestCancelled": "mcp:client-request-cancelled:",
        "EVENT_PREFIX.mcp.close": "mcp:close:",
        "EVENT_PREFIX.mcp.error": "mcp:error:",
        "EVENT_PREFIX.mcp.notification": "mcp:notification:",
        "EVENT_PREFIX.mcp.open": "mcp:open:",
        "EVENT_PREFIX.mcp.stderr": "mcp:stderr:",
        "EVENT_PREFIX.mqtt.close": "mqtt:close:",
        "EVENT_PREFIX.mqtt.connected": "mqtt:connected:",
        "EVENT_PREFIX.mqtt.disconnected": "mqtt:disconnected:",
        "EVENT_PREFIX.mqtt.error": "mqtt:error:",
        "EVENT_PREFIX.mqtt.message": "mqtt:message:",
        "EVENT_PREFIX.mqtt.offline": "mqtt:offline:",
        "EVENT_PREFIX.mqtt.reconnect": "mqtt:reconnect:",
        "EVENT_PREFIX.mqtt.subscribed": "mqtt:subscribed:",
        "EVENT_PREFIX.mqtt.unsubscribed": "mqtt:unsubscribed:",
        "EVENT_PREFIX.sse.close": "sse:close:",
        "EVENT_PREFIX.sse.error": "sse:error:",
        "EVENT_PREFIX.sse.event": "sse:event:",
        "EVENT_PREFIX.sse.open": "sse:open:",
        "EVENT_PREFIX.ws.close": "ws:close:",
        "EVENT_PREFIX.ws.error": "ws:error:",
        "EVENT_PREFIX.ws.message": "ws:message:",
        "EVENT_PREFIX.ws.open": "ws:open:",
        "EVENT_PREFIX.ws.pingReceived": "ws:ping-received:",
        "EVENT_PREFIX.ws.pong": "ws:pong:",
        "IPC.ai.chat": "ai:chat",
        "IPC.ai.chatCancel": "ai:chat:cancel",
        "IPC.aiLab.batchCancel": "ai-lab:batch:cancel",
        "IPC.aiLab.batchResults": "ai-lab:batch:results",
        "IPC.aiLab.batchStatus": "ai-lab:batch:status",
        "IPC.aiLab.batchSubmit": "ai-lab:batch:submit",
        "IPC.aiLab.complete": "ai-lab:complete",
        "IPC.aiLab.completeCancel": "ai-lab:complete:cancel",
        "IPC.aiLab.exportTelemetry": "ai-lab:telemetry:export",
        "IPC.aiLab.listModels": "ai-lab:list-models",
        "IPC.aiLab.stream": "ai-lab:stream",
        "IPC.aiLab.streamCancel": "ai-lab:stream:cancel",
        "IPC.aiLab.testConnection": "ai-lab:test-connection",
        "IPC.app.checkForUpdates": "app:checkForUpdates",
        "IPC.app.getPath": "app:getPath",
        "IPC.app.getVersion": "app:getVersion",
        "IPC.bugReport.captureScreenshot": "bug-report:captureScreenshot",
        "IPC.bugReport.copyScreenshot": "bug-report:copyScreenshot",
        "IPC.bugReport.getDiagnostics": "bug-report:getDiagnostics",
        "IPC.captureBridge.start": "capture-bridge:start",
        "IPC.captureBridge.status": "capture-bridge:status",
        "IPC.captureBridge.stop": "capture-bridge:stop",
        "IPC.collection.ackMergeExternal": "collection:ack-merge-external",
        "IPC.collection.getFileInfo": "collection:get-file-info",
        "IPC.collection.inspectExportTarget": "collection:inspect-export-target",
        "IPC.collection.loadDirectory": "collection:load-directory",
        "IPC.collection.mergeExternal": "collection:merge-external",
        "IPC.collection.openInExplorer": "collection:open-in-explorer",
        "IPC.collection.resolveSyncConflict": "collection:resolve-sync-conflict",
        "IPC.collection.saveBrunoDirectory": "collection:save-bruno-directory",
        "IPC.collection.saveDirectory": "collection:save-directory",
        "IPC.collection.selectDirectory": "collection:select-directory",
        "IPC.collection.setFolderSync": "collection:set-folder-sync",
        "IPC.collection.unwatch": "collection:unwatch",
        "IPC.collection.watch": "collection:watch",
        "IPC.collectionSync.setGate": "collection-sync:set-gate",
        "IPC.deepLink.acknowledge": "deep-link:acknowledge",
        "IPC.deepLink.fetchImport": "deep-link:fetch-import",
        "IPC.deepLink.fetchShare": "deep-link:fetch-share",
        "IPC.deepLink.ready": "deep-link:ready",
        "IPC.dialog.openFile": "dialog:openFile",
        "IPC.dialog.saveFile": "dialog:saveFile",
        "IPC.externalSecrets.clear": "external-secrets:clear",
        "IPC.externalSecrets.create": "external-secrets:create",
        "IPC.externalSecrets.delete": "external-secrets:delete",
        "IPC.externalSecrets.list": "external-secrets:list",
        "IPC.externalSecrets.update": "external-secrets:update",
        "IPC.fs.readFile": "fs:readFile",
        "IPC.fs.saveHttpRegression": "fs:saveHttpRegression",
        "IPC.fs.writeFile": "fs:writeFile",
        "IPC.git.add": "git:add",
        "IPC.git.branchList": "git:branch:list",
        "IPC.git.cancel": "git:cancel",
        "IPC.git.checkoutBranch": "git:branch:checkout",
        "IPC.git.clone": "git:clone",
        "IPC.git.commit": "git:commit",
        "IPC.git.createBranch": "git:branch:create",
        "IPC.git.diff": "git:diff",
        "IPC.git.discard": "git:discard",
        "IPC.git.fetch": "git:fetch",
        "IPC.git.init": "git:init",
        "IPC.git.log": "git:log",
        "IPC.git.mergeAbort": "git:merge:abort",
        "IPC.git.mergeComplete": "git:merge:complete",
        "IPC.git.mergeConflict": "git:merge:conflict",
        "IPC.git.mergeResolve": "git:merge:resolve",
        "IPC.git.mergeStart": "git:merge:start",
        "IPC.git.mergeState": "git:merge:state",
        "IPC.git.pull": "git:pull",
        "IPC.git.push": "git:push",
        "IPC.git.setRemote": "git:remote:set",
        "IPC.git.status": "git:status",
        "IPC.git.sync": "git:sync",
        "IPC.git.unstage": "git:unstage",
        "IPC.git.worktreeFingerprint": "git:worktree:fingerprint",
        "IPC.grpc.cancelRequest": "grpc:cancel-request",
        "IPC.grpc.cancelStream": "grpc:cancel-stream",
        "IPC.grpc.endStream": "grpc:end-stream",
        "IPC.grpc.reflect": "grpc:reflect",
        "IPC.grpc.request": "grpc:request",
        "IPC.grpc.sendMessage": "grpc:send-message",
        "IPC.grpc.startStream": "grpc:start-stream",
        "IPC.http.cancel": "http:cancel",
        "IPC.http.download": "http:download",
        "IPC.http.request": "http:request",
        "IPC.http.revealDownload": "http:revealDownload",
        "IPC.kafka.alterQuotas": "kafka:alter-quotas",
        "IPC.kafka.alterTopicConfigs": "kafka:alter-topic-configs",
        "IPC.kafka.beginTransaction": "kafka:transaction-begin",
        "IPC.kafka.closeProducerStream": "kafka:producer-stream-close",
        "IPC.kafka.commitMessage": "kafka:consumer-commit-message",
        "IPC.kafka.connect": "kafka:connect",
        "IPC.kafka.createAcl": "kafka:create-acl",
        "IPC.kafka.createPartitions": "kafka:create-partitions",
        "IPC.kafka.createTopic": "kafka:create-topic",
        "IPC.kafka.deleteAcls": "kafka:delete-acls",
        "IPC.kafka.deleteGroup": "kafka:delete-group",
        "IPC.kafka.deleteGroupOffsets": "kafka:delete-group-offsets",
        "IPC.kafka.deleteRecords": "kafka:delete-records",
        "IPC.kafka.deleteTopic": "kafka:delete-topic",
        "IPC.kafka.describeAcls": "kafka:describe-acls",
        "IPC.kafka.describeCluster": "kafka:describe-cluster",
        "IPC.kafka.describeQuotas": "kafka:describe-quotas",
        "IPC.kafka.disconnect": "kafka:disconnect",
        "IPC.kafka.endTransaction": "kafka:transaction-end",
        "IPC.kafka.inspectGroup": "kafka:inspect-group",
        "IPC.kafka.inspectTopic": "kafka:inspect-topic",
        "IPC.kafka.listGroups": "kafka:list-groups",
        "IPC.kafka.listTopics": "kafka:list-topics",
        "IPC.kafka.openProducerStream": "kafka:producer-stream-open",
        "IPC.kafka.pauseConsumer": "kafka:consumer-pause",
        "IPC.kafka.pausePartitions": "kafka:consumer-pause-partitions",
        "IPC.kafka.produce": "kafka:produce",
        "IPC.kafka.produceBatch": "kafka:produce-batch",
        "IPC.kafka.registryGetSchema": "kafka:registry-get-schema",
        "IPC.kafka.registryListSubjects": "kafka:registry-list-subjects",
        "IPC.kafka.registryListVersions": "kafka:registry-list-versions",
        "IPC.kafka.resetGroupOffsets": "kafka:reset-group-offsets",
        "IPC.kafka.resumeConsumer": "kafka:consumer-resume",
        "IPC.kafka.resumePartitions": "kafka:consumer-resume-partitions",
        "IPC.kafka.seekConsumer": "kafka:consumer-seek",
        "IPC.kafka.subscribe": "kafka:subscribe",
        "IPC.kafka.unsubscribe": "kafka:unsubscribe",
        "IPC.kafka.writeProducerStream": "kafka:producer-stream-write",
        "IPC.keychain.rotate": "keychain:rotate",
        "IPC.keychain.status": "keychain:status",
        "IPC.log.clear": "log:clear",
        "IPC.log.getHistory": "log:getHistory",
        "IPC.mcp.cancel": "mcp:cancel",
        "IPC.mcp.clientResponse": "mcp:client-response",
        "IPC.mcp.conformance": "mcp:conformance",
        "IPC.mcp.connect": "mcp:connect",
        "IPC.mcp.disconnect": "mcp:disconnect",
        "IPC.mcp.importCommit": "mcp:import:commit",
        "IPC.mcp.importScan": "mcp:import:scan",
        "IPC.mcp.oauthSignOut": "mcp:oauth:signOut",
        "IPC.mcp.oauthStatus": "mcp:oauth:status",
        "IPC.mcp.request": "mcp:request",
        "IPC.mcp.revokeStdioApprovals": "mcp:stdio:revoke-approvals",
        "IPC.mcp.setRoots": "mcp:set-roots",
        "IPC.mcpControl.start": "mcp-control:start",
        "IPC.mcpControl.status": "mcp-control:status",
        "IPC.mcpControl.stop": "mcp-control:stop",
        "IPC.mcpControl.toolResult": "mcp-control:tool-result",
        "IPC.mock.start": "mock:start",
        "IPC.mock.status": "mock:status",
        "IPC.mock.stop": "mock:stop",
        "IPC.mqtt.connect": "mqtt:connect",
        "IPC.mqtt.disconnect": "mqtt:disconnect",
        "IPC.mqtt.publish": "mqtt:publish",
        "IPC.mqtt.request": "mqtt:request",
        "IPC.mqtt.requestCancel": "mqtt:request-cancel",
        "IPC.mqtt.subscribe": "mqtt:subscribe",
        "IPC.mqtt.unsubscribe": "mqtt:unsubscribe",
        "IPC.notification.error": "notification:error",
        "IPC.notification.isSupported": "notification:isSupported",
        "IPC.notification.requestComplete": "notification:requestComplete",
        "IPC.notification.show": "notification:show",
        "IPC.notification.updateAvailable": "notification:updateAvailable",
        "IPC.owsWorkspace.delete": "ows-workspace:delete",
        "IPC.owsWorkspace.list": "ows-workspace:list",
        "IPC.owsWorkspace.load": "ows-workspace:load",
        "IPC.owsWorkspace.save": "ows-workspace:save",
        "IPC.quit.ready": "quit:ready",
        "IPC.quit.reply": "quit:reply",
        "IPC.s3Sync.bind": "s3-sync:bind",
        "IPC.s3Sync.cancel": "s3-sync:cancel",
        "IPC.s3Sync.commit": "s3-sync:commit",
        "IPC.s3Sync.list": "s3-sync:list",
        "IPC.s3Sync.sync": "s3-sync:sync",
        "IPC.s3Sync.unbind": "s3-sync:unbind",
        "IPC.secret.clear": "secret:clear",
        "IPC.secret.copy": "secret:copy",
        "IPC.secret.delete": "secret:delete",
        "IPC.secret.describe": "secret:describe",
        "IPC.secret.list": "secret:list",
        "IPC.secret.store": "secret:store",
        "IPC.security.setExecutionPolicy": "security:setExecutionPolicy",
        "IPC.shell.openExternal": "shell:openExternal",
        "IPC.socketio.connect": "socketio:connect",
        "IPC.socketio.disconnect": "socketio:disconnect",
        "IPC.socketio.emit": "socketio:emit",
        "IPC.socketio.replyAck": "socketio:reply-ack",
        "IPC.sse.connect": "sse:connect",
        "IPC.sse.disconnect": "sse:disconnect",
        "IPC.store.clear": "store:clear",
        "IPC.store.delete": "store:delete",
        "IPC.store.get": "store:get",
        "IPC.store.has": "store:has",
        "IPC.store.set": "store:set",
        "IPC.telemetry.setConsent": "telemetry:setConsent",
        "IPC.updater.cancel": "updater:cancel",
        "IPC.updater.check": "updater:check",
        "IPC.updater.download": "updater:download",
        "IPC.updater.restart": "updater:restart",
        "IPC.updater.setConfig": "updater:setConfig",
        "IPC.updater.status": "updater:getStatus",
        "IPC.vault.clear": "vault:clear",
        "IPC.vault.get": "vault:get",
        "IPC.vault.set": "vault:set",
        "IPC.vault.unset": "vault:unset",
        "IPC.window.close": "window:close",
        "IPC.window.maximize": "window:maximize",
        "IPC.window.minimize": "window:minimize",
        "IPC.window.new": "window:new",
        "IPC.ws.connect": "ws:connect",
        "IPC.ws.disconnect": "ws:disconnect",
        "IPC.ws.ping": "ws:ping",
        "IPC.ws.send": "ws:send",
        "VALID_EVENT_CHANNELS.0": "menu:import",
        "VALID_EVENT_CHANNELS.1": "menu:export",
        "VALID_EVENT_CHANNELS.2": "menu:new-request",
        "VALID_EVENT_CHANNELS.3": "menu:close-tab",
        "VALID_EVENT_CHANNELS.4": "menu:reopen-tab",
        "VALID_EVENT_CHANNELS.5": "menu:settings",
        "VALID_EVENT_CHANNELS.6": "menu:report-bug",
        "VALID_EVENT_CHANNELS.7": "app:focus",
        "VALID_EVENT_CHANNELS.8": "app:check-updates",
      }
    `);
  });

  it('keeps ALL_IPC_CHANNELS in sync with IPC', () => {
    expect(ALL_IPC_CHANNELS).toEqual(Object.values(flatten(IPC)));
  });
});

// The per-area modules are composed with object spreads, which silently let a
// later module overwrite a group of the same name. Read every module from disk
// so a new area module is covered without editing this test.
describe('IPC channel area modules', () => {
  const areaDir = path.resolve(__dirname, '../../shared/channels');

  async function loadAreaExports(): Promise<Array<{ name: string; value: object }>> {
    const files = readdirSync(areaDir).filter((file) => file.endsWith('.ts'));
    const loaded = await Promise.all(
      files.map(async (file) => {
        const mod = (await import(path.join(areaDir, file))) as Record<string, unknown>;
        return Object.entries(mod).map(([name, value]) => ({ name, value: value as object }));
      })
    );
    return loaded.flat();
  }

  it.each([
    ['_IPC', IPC],
    ['_EVENT', EVENT],
    ['_EVENT_PREFIX', EVENT_PREFIX],
  ] as const)('never declares the same %s group in two area modules', async (suffix, composed) => {
    const exports = (await loadAreaExports()).filter((e) => e.name.endsWith(suffix));
    expect(exports.length).toBeGreaterThan(0);
    const groups = exports.flatMap((e) => Object.keys(e.value));
    const duplicates = groups.filter((group, index) => groups.indexOf(group) !== index);
    expect(duplicates).toEqual([]);
    // Every area group is composed, and the composition adds nothing else.
    expect(Object.keys(composed).sort()).toEqual([...groups].sort());
  });

  it('never reuses a channel string across IPC groups', () => {
    const values = ALL_IPC_CHANNELS;
    const duplicates = values.filter((value, index) => values.indexOf(value) !== index);
    expect(duplicates).toEqual([]);
  });
});
