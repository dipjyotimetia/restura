import { escapeJson, escapeShell } from './types';

export interface MqttGenerateOptions {
  /** Broker URL as typed (mqtt://, mqtts://, ws://, wss://); `{{variables}}` stay unresolved. */
  brokerUrl: string;
  clientId?: string;
  /** 4 = MQTT 3.1.1, 5 = MQTT 5.0. */
  protocolVersion?: 4 | 5;
  username?: string;
  /** Whether a password is configured. Its value is never passed in: snippets read MQTT_PASSWORD. */
  hasPassword?: boolean;
  keepalive?: number;
  cleanStart?: boolean;
  /** Sample publish. */
  topic?: string;
  payload?: string;
  qos?: 0 | 1 | 2;
  retain?: boolean;
  /** Topic filters to subscribe to. */
  subscriptions?: string[];
}

interface BrokerParts {
  scheme: string;
  host: string;
  port: number;
  path: string;
  tls: boolean;
  websocket: boolean;
}

const DEFAULT_PORTS: Record<string, number> = {
  mqtt: 1883,
  tcp: 1883,
  mqtts: 8883,
  ssl: 8883,
  tls: 8883,
  ws: 80,
  wss: 443,
};

/** Split a broker URL without `new URL`, so `{{host}}` placeholders survive. */
export function parseBrokerUrl(url: string): BrokerParts {
  const m = /^([a-z]+):\/\/([^/:?#]+)(?::(\d+))?([^?#]*)/i.exec(url.trim());
  const scheme = (m?.[1] ?? 'mqtt').toLowerCase();
  const host = m?.[2] ?? (url.trim() || 'localhost');
  const port = m?.[3] ? Number(m[3]) : (DEFAULT_PORTS[scheme] ?? 1883);
  const websocket = scheme === 'ws' || scheme === 'wss';
  return {
    scheme,
    host,
    port,
    path: m?.[4] || (websocket ? '/mqtt' : ''),
    tls: scheme === 'mqtts' || scheme === 'wss' || scheme === 'ssl' || scheme === 'tls',
    websocket,
  };
}

const TOPIC_PLACEHOLDER = 'test/topic';

/** Numbers are interpolated raw, so coerce defensively to a non-negative integer. */
const safeInt = (n: unknown): number => {
  const v = Math.trunc(Number(n));
  return Number.isFinite(v) && v >= 0 ? v : 0;
};

export const generateMqttJavaScript = (o: MqttGenerateOptions): string => {
  const opts: string[] = [];
  if (o.clientId) opts.push(`  clientId: "${escapeJson(o.clientId)}"`);
  if (o.protocolVersion) opts.push(`  protocolVersion: ${o.protocolVersion}`);
  if (o.username) opts.push(`  username: "${escapeJson(o.username)}"`);
  if (o.hasPassword) opts.push(`  password: process.env.MQTT_PASSWORD`);
  if (o.keepalive !== undefined) opts.push(`  keepalive: ${safeInt(o.keepalive)}`);
  if (o.cleanStart !== undefined) opts.push(`  clean: ${o.cleanStart === true}`);
  const qos = o.qos ?? 0;

  let code = `// npm i mqtt\nimport mqtt from 'mqtt';\n\n`;
  code +=
    opts.length > 0
      ? `const client = mqtt.connect("${escapeJson(o.brokerUrl)}", {\n${opts.join(',\n')},\n});\n\n`
      : `const client = mqtt.connect("${escapeJson(o.brokerUrl)}");\n\n`;
  code += `client.on('connect', () => {\n`;
  code += `  console.log('Connected');\n`;
  for (const filter of o.subscriptions ?? []) {
    code += `  client.subscribe("${escapeJson(filter)}", { qos: ${qos} });\n`;
  }
  code += `  client.publish("${escapeJson(o.topic || TOPIC_PLACEHOLDER)}", ${JSON.stringify(o.payload ?? '')}, { qos: ${qos}, retain: ${o.retain ?? false} });\n`;
  code += `});\n\n`;
  code += `client.on('message', (topic, message) => {\n`;
  code += `  console.log('Received:', topic, message.toString());\n`;
  code += `});\n\n`;
  code += `client.on('error', (err) => console.error('Error:', err));\n`;
  return code;
};

export const generateMqttPython = (o: MqttGenerateOptions): string => {
  const b = parseBrokerUrl(o.brokerUrl);
  const qos = o.qos ?? 0;
  const v5 = o.protocolVersion === 5;
  const ctor = [
    'mqtt.CallbackAPIVersion.VERSION2',
    ...(o.clientId ? [`client_id=${JSON.stringify(o.clientId)}`] : []),
    `protocol=${v5 ? 'mqtt.MQTTv5' : 'mqtt.MQTTv311'}`,
    ...(b.websocket ? ['transport="websockets"'] : []),
    ...(!v5 && o.cleanStart !== undefined
      ? [`clean_session=${o.cleanStart ? 'True' : 'False'}`]
      : []),
  ];

  let code = `# pip install paho-mqtt\n`;
  code += o.hasPassword ? `import os\n\n` : '';
  code += `import paho.mqtt.client as mqtt\n\n`;
  code += `client = mqtt.Client(${ctor.join(', ')})\n`;
  if (b.websocket) code += `client.ws_set_options(path=${JSON.stringify(b.path)})\n`;
  if (b.tls) code += `client.tls_set()\n`;
  if (o.username || o.hasPassword) {
    const pw = o.hasPassword ? ', os.environ["MQTT_PASSWORD"]' : '';
    code += `client.username_pw_set(${JSON.stringify(o.username ?? '')}${pw})\n`;
  }
  code += `\n\n`;
  code += `def on_connect(client, userdata, flags, reason_code, properties):\n`;
  code += `    print("Connected:", reason_code)\n`;
  for (const filter of o.subscriptions ?? []) {
    code += `    client.subscribe(${JSON.stringify(filter)}, qos=${qos})\n`;
  }
  code += `    client.publish(${JSON.stringify(o.topic || TOPIC_PLACEHOLDER)}, ${JSON.stringify(o.payload ?? '')}, qos=${qos}, retain=${o.retain ? 'True' : 'False'})\n\n\n`;
  code += `def on_message(client, userdata, msg):\n`;
  code += `    print("Received:", msg.topic, msg.payload.decode())\n\n\n`;
  code += `client.on_connect = on_connect\n`;
  code += `client.on_message = on_message\n`;
  const connectArgs = [JSON.stringify(b.host), String(b.port), String(safeInt(o.keepalive ?? 60))];
  if (v5 && o.cleanStart !== undefined) {
    connectArgs.push(`clean_start=${o.cleanStart ? 'True' : 'False'}`);
  }
  code += `client.connect(${connectArgs.join(', ')})\n`;
  code += `client.loop_forever()\n`;
  return code;
};

export const generateMqttMosquitto = (o: MqttGenerateOptions): string => {
  const b = parseBrokerUrl(o.brokerUrl);
  const parts = ['mosquitto_pub', `-h ${escapeShell(b.host)}`, `-p ${b.port}`];
  parts.push(`-V ${o.protocolVersion === 5 ? 'mqttv5' : 'mqttv311'}`);
  if (o.clientId) parts.push(`-i ${escapeShell(o.clientId)}`);
  if (o.username) parts.push(`-u ${escapeShell(o.username)}`);
  if (o.hasPassword) parts.push(`-P "$MQTT_PASSWORD"`);
  if (o.keepalive !== undefined) parts.push(`-k ${safeInt(o.keepalive)}`);
  if (b.tls) parts.push('--capath /etc/ssl/certs');
  parts.push(`-t ${escapeShell(o.topic || TOPIC_PLACEHOLDER)}`);
  parts.push(`-m ${escapeShell(o.payload ?? '')}`);
  parts.push(`-q ${o.qos ?? 0}`);
  if (o.retain) parts.push('-r');
  let code = '';
  if (b.websocket)
    code += '# mosquitto_pub speaks MQTT over TCP only; point it at the TCP listener.\n';
  code += `${parts.join(' \\\n  ')}\n`;
  return code;
};

export const mqttCodeGenerators = {
  javascript: { name: 'JavaScript (mqtt.js)', generate: generateMqttJavaScript },
  python: { name: 'Python (paho-mqtt)', generate: generateMqttPython },
  mosquitto: { name: 'mosquitto_pub', generate: generateMqttMosquitto },
};

export type MqttCodeGeneratorType = keyof typeof mqttCodeGenerators;
