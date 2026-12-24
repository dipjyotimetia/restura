import { CHANNEL_PREFIXES, EVENT, IPC } from '../../shared/channels';
import type { ElectronAPI } from '../../types/electron-api';
import { addWrappedListener, channelEventBridge } from '../handlers/channel-event-bridge';
import { invoke, send } from './invoke';

type ProtocolApi = Pick<
  ElectronAPI,
  'http' | 'grpc' | 'websocket' | 'socketio' | 'sse' | 'mcp' | 'kafka' | 'mqtt'
>;

export const protocolApi: ProtocolApi = {
  http: {
    request: invoke<ElectronAPI['http']['request']>(IPC.http.request),
    cancel: invoke<ElectronAPI['http']['cancel']>(IPC.http.cancel),
    download: invoke<ElectronAPI['http']['download']>(IPC.http.download),
    revealDownload: invoke<ElectronAPI['http']['revealDownload']>(IPC.http.revealDownload),
    onDownloadProgress: (callback) =>
      addWrappedListener(EVENT.httpDownloadProgress, callback as (...args: unknown[]) => void),
  },
  grpc: {
    request: invoke<ElectronAPI['grpc']['request']>(IPC.grpc.request),
    cancelRequest: invoke<ElectronAPI['grpc']['cancelRequest']>(IPC.grpc.cancelRequest),
    reflect: invoke<ElectronAPI['grpc']['reflect']>(IPC.grpc.reflect),
    startStream: send<ElectronAPI['grpc']['startStream']>(IPC.grpc.startStream),
    sendMessage: send<ElectronAPI['grpc']['sendMessage']>(IPC.grpc.sendMessage),
    endStream: send<ElectronAPI['grpc']['endStream']>(IPC.grpc.endStream),
    cancelStream: send<ElectronAPI['grpc']['cancelStream']>(IPC.grpc.cancelStream),
    on: channelEventBridge(CHANNEL_PREFIXES.grpc).on,
  },
  websocket: {
    connect: invoke<ElectronAPI['websocket']['connect']>(IPC.ws.connect),
    send: invoke<ElectronAPI['websocket']['send']>(IPC.ws.send),
    ping: invoke<ElectronAPI['websocket']['ping']>(IPC.ws.ping),
    disconnect: invoke<ElectronAPI['websocket']['disconnect']>(IPC.ws.disconnect),
    ...channelEventBridge(CHANNEL_PREFIXES.ws),
  },
  socketio: {
    connect: invoke<ElectronAPI['socketio']['connect']>(IPC.socketio.connect),
    emit: invoke<ElectronAPI['socketio']['emit']>(IPC.socketio.emit),
    replyAck: invoke<ElectronAPI['socketio']['replyAck']>(IPC.socketio.replyAck),
    disconnect: invoke<ElectronAPI['socketio']['disconnect']>(IPC.socketio.disconnect),
    ...channelEventBridge(CHANNEL_PREFIXES.socketio),
  },
  sse: {
    connect: invoke<ElectronAPI['sse']['connect']>(IPC.sse.connect),
    disconnect: invoke<ElectronAPI['sse']['disconnect']>(IPC.sse.disconnect),
    ...channelEventBridge(CHANNEL_PREFIXES.sse),
  },
  mcp: {
    connect: invoke<ElectronAPI['mcp']['connect']>(IPC.mcp.connect),
    request: invoke<ElectronAPI['mcp']['request']>(IPC.mcp.request),
    cancel: invoke<ElectronAPI['mcp']['cancel']>(IPC.mcp.cancel),
    disconnect: invoke<ElectronAPI['mcp']['disconnect']>(IPC.mcp.disconnect),
    revokeStdioApprovals: invoke<ElectronAPI['mcp']['revokeStdioApprovals']>(
      IPC.mcp.revokeStdioApprovals
    ),
    respondClientRequest: invoke<ElectronAPI['mcp']['respondClientRequest']>(
      IPC.mcp.clientResponse
    ),
    setRoots: invoke<ElectronAPI['mcp']['setRoots']>(IPC.mcp.setRoots),
    oauthStatus: invoke<ElectronAPI['mcp']['oauthStatus']>(IPC.mcp.oauthStatus),
    oauthSignOut: invoke<ElectronAPI['mcp']['oauthSignOut']>(IPC.mcp.oauthSignOut),
    importScan: invoke<ElectronAPI['mcp']['importScan']>(IPC.mcp.importScan),
    importCommit: invoke<ElectronAPI['mcp']['importCommit']>(IPC.mcp.importCommit),
    conformance: invoke<ElectronAPI['mcp']['conformance']>(IPC.mcp.conformance),
    ...channelEventBridge(CHANNEL_PREFIXES.mcp),
  },
  kafka: {
    connect: invoke<ElectronAPI['kafka']['connect']>(IPC.kafka.connect),
    produce: invoke<ElectronAPI['kafka']['produce']>(IPC.kafka.produce),
    produceBatch: invoke<ElectronAPI['kafka']['produceBatch']>(IPC.kafka.produceBatch),
    openProducerStream: invoke<ElectronAPI['kafka']['openProducerStream']>(
      IPC.kafka.openProducerStream
    ),
    writeProducerStream: invoke<ElectronAPI['kafka']['writeProducerStream']>(
      IPC.kafka.writeProducerStream
    ),
    closeProducerStream: invoke<ElectronAPI['kafka']['closeProducerStream']>(
      IPC.kafka.closeProducerStream
    ),
    beginTransaction: invoke<ElectronAPI['kafka']['beginTransaction']>(IPC.kafka.beginTransaction),
    endTransaction: invoke<ElectronAPI['kafka']['endTransaction']>(IPC.kafka.endTransaction),
    subscribe: invoke<ElectronAPI['kafka']['subscribe']>(IPC.kafka.subscribe),
    pauseConsumer: invoke<ElectronAPI['kafka']['pauseConsumer']>(IPC.kafka.pauseConsumer),
    resumeConsumer: invoke<ElectronAPI['kafka']['resumeConsumer']>(IPC.kafka.resumeConsumer),
    pausePartitions: invoke<ElectronAPI['kafka']['pausePartitions']>(IPC.kafka.pausePartitions),
    resumePartitions: invoke<ElectronAPI['kafka']['resumePartitions']>(IPC.kafka.resumePartitions),
    seekConsumer: invoke<ElectronAPI['kafka']['seekConsumer']>(IPC.kafka.seekConsumer),
    commitMessage: invoke<ElectronAPI['kafka']['commitMessage']>(IPC.kafka.commitMessage),
    unsubscribe: invoke<ElectronAPI['kafka']['unsubscribe']>(IPC.kafka.unsubscribe),
    disconnect: invoke<ElectronAPI['kafka']['disconnect']>(IPC.kafka.disconnect),
    listTopics: invoke<ElectronAPI['kafka']['listTopics']>(IPC.kafka.listTopics),
    createTopic: invoke<ElectronAPI['kafka']['createTopic']>(IPC.kafka.createTopic),
    deleteTopic: invoke<ElectronAPI['kafka']['deleteTopic']>(IPC.kafka.deleteTopic),
    listGroups: invoke<ElectronAPI['kafka']['listGroups']>(IPC.kafka.listGroups),
    inspectTopic: invoke<ElectronAPI['kafka']['inspectTopic']>(IPC.kafka.inspectTopic),
    inspectGroup: invoke<ElectronAPI['kafka']['inspectGroup']>(IPC.kafka.inspectGroup),
    resetGroupOffsets: invoke<ElectronAPI['kafka']['resetGroupOffsets']>(
      IPC.kafka.resetGroupOffsets
    ),
    deleteGroup: invoke<ElectronAPI['kafka']['deleteGroup']>(IPC.kafka.deleteGroup),
    deleteGroupOffsets: invoke<ElectronAPI['kafka']['deleteGroupOffsets']>(
      IPC.kafka.deleteGroupOffsets
    ),
    createPartitions: invoke<ElectronAPI['kafka']['createPartitions']>(IPC.kafka.createPartitions),
    alterTopicConfigs: invoke<ElectronAPI['kafka']['alterTopicConfigs']>(
      IPC.kafka.alterTopicConfigs
    ),
    deleteRecords: invoke<ElectronAPI['kafka']['deleteRecords']>(IPC.kafka.deleteRecords),
    describeCluster: invoke<ElectronAPI['kafka']['describeCluster']>(IPC.kafka.describeCluster),
    describeAcls: invoke<ElectronAPI['kafka']['describeAcls']>(IPC.kafka.describeAcls),
    createAcl: invoke<ElectronAPI['kafka']['createAcl']>(IPC.kafka.createAcl),
    deleteAcls: invoke<ElectronAPI['kafka']['deleteAcls']>(IPC.kafka.deleteAcls),
    describeQuotas: invoke<ElectronAPI['kafka']['describeQuotas']>(IPC.kafka.describeQuotas),
    alterQuotas: invoke<ElectronAPI['kafka']['alterQuotas']>(IPC.kafka.alterQuotas),
    registryListSubjects: invoke<ElectronAPI['kafka']['registryListSubjects']>(
      IPC.kafka.registryListSubjects
    ),
    registryListVersions: invoke<ElectronAPI['kafka']['registryListVersions']>(
      IPC.kafka.registryListVersions
    ),
    registryGetSchema: invoke<ElectronAPI['kafka']['registryGetSchema']>(
      IPC.kafka.registryGetSchema
    ),
    ...channelEventBridge(CHANNEL_PREFIXES.kafka),
  },
  mqtt: {
    connect: invoke<ElectronAPI['mqtt']['connect']>(IPC.mqtt.connect),
    publish: invoke<ElectronAPI['mqtt']['publish']>(IPC.mqtt.publish),
    subscribe: invoke<ElectronAPI['mqtt']['subscribe']>(IPC.mqtt.subscribe),
    unsubscribe: invoke<ElectronAPI['mqtt']['unsubscribe']>(IPC.mqtt.unsubscribe),
    disconnect: invoke<ElectronAPI['mqtt']['disconnect']>(IPC.mqtt.disconnect),
    request: invoke<ElectronAPI['mqtt']['request']>(IPC.mqtt.request),
    cancelRequest: invoke<ElectronAPI['mqtt']['cancelRequest']>(IPC.mqtt.requestCancel),
    ...channelEventBridge(CHANNEL_PREFIXES.mqtt),
  },
};
