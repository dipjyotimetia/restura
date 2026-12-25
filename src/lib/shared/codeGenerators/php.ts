import { normalizeHttpMethod } from '@shared/protocol/http-method';
import { type GenerateOptions, singleQuotedLiteral, urlWithParams } from './types';

export const generatePhp = (options: GenerateOptions): string => {
  const { request, resolvedUrl, resolvedHeaders, resolvedParams } = options;

  let urlStr = resolvedUrl || 'https://api.example.com';
  try {
    const url = new URL(urlStr);
    urlStr = urlWithParams(url, resolvedParams);
  } catch {
    // keep urlStr as-is
  }

  let php = `<?php\n\n`;
  php += `$url = ${singleQuotedLiteral(urlStr)};\n\n`;
  php += `$ch = curl_init($url);\n\n`;

  const method = normalizeHttpMethod(request.method);
  const hasBody = request.body.type !== 'none' && Boolean(request.body.raw);
  if (method === 'HEAD') {
    // Without this, cURL waits for a body that a HEAD response never has.
    php += `curl_setopt($ch, CURLOPT_NOBODY, true);\n`;
  }
  // CURLOPT_POSTFIELDS turns the request into a POST unless the method is set.
  if (method !== 'GET' || hasBody) {
    php += `curl_setopt($ch, CURLOPT_CUSTOMREQUEST, ${singleQuotedLiteral(method)});\n`;
  }

  if (Object.keys(resolvedHeaders).length > 0) {
    php += `curl_setopt($ch, CURLOPT_HTTPHEADER, [\n`;
    Object.entries(resolvedHeaders).forEach(([key, value], index, arr) => {
      // `Key:` tells cURL to leave the header out; `Key;` sends it empty.
      php += `    ${singleQuotedLiteral(value === '' ? `${key};` : `${key}: ${value}`)}`;
      if (index < arr.length - 1) php += `,`;
      php += `\n`;
    });
    php += `]);\n`;
  }

  if (hasBody && request.body.raw) {
    php += `curl_setopt($ch, CURLOPT_POSTFIELDS, ${singleQuotedLiteral(request.body.raw)});\n`;
  }

  php += `curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);\n\n`;
  php += `$response = curl_exec($ch);\n`;
  php += `$httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);\n`;
  php += `curl_close($ch);\n\n`;
  php += `echo "Status: $httpCode\\n";\n`;
  php += `echo "Response: $response\\n";`;

  return php;
};
