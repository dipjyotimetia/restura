import { isKnownHttpMethod, normalizeHttpMethod } from '@shared/protocol/http-method';
import {
  escapeJson,
  type GenerateOptions,
  jsonBodyExpression,
  proxyCredentials,
  snippetProxy,
} from './types';

const isJsonContent = (headers: Record<string, string>): boolean =>
  Object.entries(headers).some(([k, v]) => k.toLowerCase() === 'content-type' && /json/i.test(v));

export const generateNodeJS = (options: GenerateOptions): string => {
  const { request, resolvedUrl, resolvedHeaders, resolvedParams, settings } = options;

  let node = `const axios = require('axios');\n`;
  if (settings?.verifySsl === false) node += `const https = require('https');\n`;
  node += `\n`;

  node += `const url = "${escapeJson(resolvedUrl)}";\n\n`;
  node += `const config = {\n`;
  // Lower-case the well-known methods (axios idiom); extension tokens verbatim (#857).
  const normalized = normalizeHttpMethod(request.method);
  const method = isKnownHttpMethod(normalized) ? normalized.toLowerCase() : normalized;
  node += `  method: "${method}",\n`;
  node += `  url: url,\n`;

  if (Object.keys(resolvedParams).length > 0) {
    node += `  params: {\n`;
    Object.entries(resolvedParams).forEach(([key, value]) => {
      node += `    "${escapeJson(key)}": "${escapeJson(value)}",\n`;
    });
    node += `  },\n`;
  }

  if (Object.keys(resolvedHeaders).length > 0) {
    node += `  headers: {\n`;
    Object.entries(resolvedHeaders).forEach(([key, value]) => {
      node += `    "${escapeJson(key)}": "${escapeJson(value)}",\n`;
    });
    node += `  },\n`;
  }

  if (request.body.type !== 'none' && request.body.raw) {
    // axios serialises an object `data` as JSON.
    const json = request.body.type === 'json' ? jsonBodyExpression(request.body.raw) : undefined;
    node += `  data: ${json?.code ?? `"${escapeJson(request.body.raw)}"`},\n`;
    if (!json?.object && isJsonContent(resolvedHeaders)) {
      // With a JSON Content-Type axios quotes a string that isn't strict JSON.
      node += `  transformRequest: [(data) => data],\n`;
    }
  }

  if (settings?.timeout) node += `  timeout: ${settings.timeout},\n`;

  if (settings?.followRedirects !== undefined) {
    node += `  maxRedirects: ${settings.followRedirects ? settings.maxRedirects || 10 : 0},\n`;
  }

  const proxyConfig = snippetProxy(settings?.proxy);
  if (proxyConfig) {
    node += `  proxy: {\n`;
    node += `    protocol: "${proxyConfig.type}",\n`;
    node += `    host: "${escapeJson(proxyConfig.host)}",\n`;
    node += `    port: ${proxyConfig.port},\n`;
    const creds = proxyCredentials(proxyConfig);
    if (creds) {
      node += `    auth: {\n`;
      node += `      username: "${escapeJson(creds.username)}",\n`;
      node += `      password: "${escapeJson(creds.password)}",\n`;
      node += `    },\n`;
    }
    node += `  },\n`;
  }

  if (settings?.verifySsl === false) {
    node += `  httpsAgent: new https.Agent({\n`;
    node += `    rejectUnauthorized: false\n`;
    node += `  }),\n`;
  }

  node += `};\n\n`;
  node += `axios(config)\n`;
  node += `  .then(response => {\n`;
  node += `    console.log('Status:', response.status);\n`;
  node += `    console.log('Data:', response.data);\n`;
  node += `  })\n`;
  node += `  .catch(error => {\n`;
  node += `    console.error('Error:', error.message);\n`;
  node += `  });`;

  return node;
};
