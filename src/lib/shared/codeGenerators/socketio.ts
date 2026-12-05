import { socketIoConnectUrl } from '@shared/socketio-url';
import { envVarName, pythonLiteral } from './pythonLiteral';
import { escapeJson } from './types';

export interface SocketIOGenerateOptions {
  /** Server URL as typed; `{{variables}}` stay unresolved. */
  url: string;
  /** Namespace, e.g. "/chat". "/" or empty means the default namespace. */
  namespace?: string;
  /** Engine.IO path; omitted when it is the default "/socket.io". */
  path?: string;
  transports?: string[];
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /**
   * Handshake auth keys only. Auth commonly holds tokens, so values are never
   * embedded: each key reads from an environment variable instead.
   */
  authKeys?: string[];
  /** Sample emit. */
  eventName?: string;
  /** Emit arguments as typed: a JSON array spreads into several args. */
  args?: string;
}

const DEFAULT_PATH = '/socket.io';

/** The emit arguments as JSON values; unparseable text is sent as one string. */
function parseArgs(text: string | undefined): unknown[] {
  if (text === undefined || text.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [text];
  }
}

function namespaceOf(options: SocketIOGenerateOptions): string {
  const ns = options.namespace?.trim();
  return ns && ns !== '/' ? (ns.startsWith('/') ? ns : `/${ns}`) : '';
}

/**
 * The `io()` target: the namespace joins the URL exactly as the runtime joins
 * it (replacing the path, keeping the query). A URL that doesn't parse yet
 * (e.g. `{{baseUrl}}`) gets the namespace inserted before any query/fragment.
 */
function connectTarget(url: string, ns: string): string {
  if (!ns) return url;
  try {
    return socketIoConnectUrl(url, ns);
  } catch {
    const cut = url.search(/[?#]/);
    const base = cut < 0 ? url : url.slice(0, cut);
    const rest = cut < 0 ? '' : url.slice(cut);
    return `${base.replace(/\/+$/, '')}${ns}${rest}`;
  }
}

function customPath(options: SocketIOGenerateOptions): string | undefined {
  const p = options.path?.trim();
  return p && p !== DEFAULT_PATH && p !== `${DEFAULT_PATH}/` ? p : undefined;
}

const hasEntries = (r: Record<string, string> | undefined): r is Record<string, string> =>
  !!r && Object.keys(r).length > 0;

export const generateSocketIOJavaScript = (options: SocketIOGenerateOptions): string => {
  const ns = namespaceOf(options);
  const path = customPath(options);
  const authKeys = options.authKeys?.filter((k) => k.trim()) ?? [];

  const opts: string[] = [];
  if (path) opts.push(`  path: "${escapeJson(path)}"`);
  if (options.transports && options.transports.length > 0) {
    opts.push(`  transports: ${JSON.stringify(options.transports)}`);
  }
  if (hasEntries(options.query)) opts.push(`  query: ${JSON.stringify(options.query)}`);
  if (hasEntries(options.headers)) {
    opts.push(`  extraHeaders: ${JSON.stringify(options.headers)}`);
  }
  if (authKeys.length > 0) {
    const lines = authKeys
      .map((k) => `    "${escapeJson(k)}": process.env.${envVarName('SOCKETIO_AUTH', k)}`)
      .join(',\n');
    opts.push(`  auth: {\n${lines}\n  }`);
  }

  let code = `// npm i socket.io-client\nimport { io } from 'socket.io-client';\n\n`;
  const target = `"${escapeJson(connectTarget(options.url, ns))}"`;
  code +=
    opts.length > 0
      ? `const socket = io(${target}, {\n${opts.join(',\n')}\n});\n\n`
      : `const socket = io(${target});\n\n`;

  code += `socket.on('connect', () => {\n`;
  code += `  console.log('Connected', socket.id);\n`;
  if (options.eventName?.trim()) {
    const args = parseArgs(options.args).map((a) => JSON.stringify(a));
    code += `  socket.emit(${[JSON.stringify(options.eventName), ...args].join(', ')});\n`;
  }
  code += `});\n\n`;
  code += `socket.onAny((event, ...args) => {\n`;
  code += `  console.log('Received:', event, args);\n`;
  code += `});\n\n`;
  code += `socket.on('connect_error', (err) => console.error('Connect error:', err.message));\n`;
  code += `socket.on('disconnect', (reason) => console.log('Disconnected:', reason));\n`;
  return code;
};

export const generateSocketIOPython = (options: SocketIOGenerateOptions): string => {
  const ns = namespaceOf(options);
  const path = customPath(options);
  const authKeys = options.authKeys?.filter((k) => k.trim()) ?? [];
  const nsArg = ns ? `, namespace=${JSON.stringify(ns)}` : '';

  let url = options.url;
  if (hasEntries(options.query)) {
    const qs = Object.entries(options.query)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    url += `${url.includes('?') ? '&' : '?'}${qs}`;
  }

  let code = `# pip install "python-socketio[client]"\n`;
  code += authKeys.length > 0 ? `import os\n\nimport socketio\n\n` : `import socketio\n\n`;
  code += `sio = socketio.Client()\n\n\n`;

  code += `@sio.event${ns ? `(namespace=${JSON.stringify(ns)})` : ''}\n`;
  code += `def connect():\n`;
  code += `    print("Connected")\n`;
  if (options.eventName?.trim()) {
    const args = parseArgs(options.args);
    const data =
      args.length === 0
        ? ''
        : args.length === 1
          ? `, ${pythonLiteral(args[0])}`
          : `, (${args.map(pythonLiteral).join(', ')})`;
    code += `    sio.emit(${JSON.stringify(options.eventName)}${data}${nsArg})\n`;
  }
  code += `\n\n`;
  code += `@sio.on("*"${nsArg})\n`;
  code += `def catch_all(event, *args):\n`;
  code += `    print("Received:", event, args)\n\n\n`;

  const kwargs: string[] = [];
  if (ns) kwargs.push(`namespaces=[${JSON.stringify(ns)}]`);
  if (path) kwargs.push(`socketio_path=${JSON.stringify(path)}`);
  if (options.transports && options.transports.length > 0) {
    kwargs.push(`transports=${pythonLiteral(options.transports)}`);
  }
  if (hasEntries(options.headers)) kwargs.push(`headers=${pythonLiteral(options.headers)}`);
  if (authKeys.length > 0) {
    const entries = authKeys
      .map(
        (k) => `${JSON.stringify(k)}: os.environ[${JSON.stringify(envVarName('SOCKETIO_AUTH', k))}]`
      )
      .join(', ');
    kwargs.push(`auth={${entries}}`);
  }
  const args = [JSON.stringify(url), ...kwargs];
  code +=
    kwargs.length > 0
      ? `sio.connect(\n${args.map((a) => `    ${a},`).join('\n')}\n)\n`
      : `sio.connect(${args[0]})\n`;
  code += `sio.wait()\n`;
  return code;
};

export const socketioCodeGenerators = {
  javascript: { name: 'JavaScript (socket.io-client)', generate: generateSocketIOJavaScript },
  python: { name: 'Python (python-socketio)', generate: generateSocketIOPython },
};

export type SocketIOCodeGeneratorType = keyof typeof socketioCodeGenerators;
