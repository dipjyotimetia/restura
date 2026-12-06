/**
 * URL Validator and SSRF Protection
 * Prevents Server-Side Request Forgery attacks by validating URLs
 */

// The SSRF policy (blocklists, private ranges, metadata endpoints, path checks)
// lives once in the shared guard every backend runs; this module only adds
// renderer-side advisory warnings on top of it.
import {
  type URLValidationOptions,
  type URLValidationResult,
  validateURL as validateSharedURL,
} from '@shared/protocol/url-validation';

/** Ports commonly bound by internal services — advisory warning only. */
const SUSPICIOUS_PORTS = [22, 23, 25, 110, 143, 445, 3306, 5432, 6379, 27017];

export type { URLValidationOptions, URLValidationResult };

/**
 * Validates a URL for security concerns (SSRF protection) via the shared guard,
 * then adds renderer-only advisory warnings (suspicious ports, IP-literal hosts).
 */
export function validateURL(
  urlString: string,
  options: URLValidationOptions = {}
): URLValidationResult {
  const result = validateSharedURL(urlString, options);
  if (!result.valid) return result;

  const warnings = [...(result.warnings ?? [])];
  const url = new URL(urlString);
  if (url.port && SUSPICIOUS_PORTS.includes(parseInt(url.port, 10))) {
    warnings.push(`Port ${url.port} is commonly used for internal services`);
  }
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(url.hostname)) {
    warnings.push('Using IP address instead of domain name may be less secure');
  }

  return { valid: true, ...(warnings.length > 0 && { warnings }) };
}

/**
 * Sanitizes a URL by removing potentially dangerous elements
 */
export function sanitizeURL(urlString: string): string {
  try {
    const url = new URL(urlString);

    // Remove credentials from URL
    url.username = '';
    url.password = '';

    // Remove hash (fragment) as it can contain script execution
    url.hash = '';

    return url.toString();
  } catch {
    return urlString;
  }
}

/**
 * Check if a hostname resolves to a private IP
 * Note: This is a client-side check and may not catch all cases
 */
export function isLikelyPrivateHost(hostname: string): boolean {
  const lowerHostname = hostname.toLowerCase();

  // Check common internal hostname patterns
  const internalPatterns = [
    /^.*\.local$/,
    /^.*\.internal$/,
    /^.*\.lan$/,
    /^.*\.corp$/,
    /^.*\.intranet$/,
    /^intranet\./,
    /^internal\./,
    /^private\./,
    /^dev\./,
    /^staging\./,
    /^test\./,
  ];

  for (const pattern of internalPatterns) {
    if (pattern.test(lowerHostname)) {
      return true;
    }
  }

  return false;
}

/**
 * Extracts and validates URL from user input with environment variable substitution
 */
export function validateURLWithVariables(
  urlString: string,
  variables: Record<string, string>,
  options: URLValidationOptions = {}
): URLValidationResult {
  // First, resolve any environment variables
  let resolvedUrl = urlString;
  const variablePattern = /\{\{([^}]+)\}\}/g;

  for (const match of urlString.matchAll(variablePattern)) {
    const varName = match[1]?.trim();
    const varValue = varName ? variables[varName] : undefined;

    if (varValue !== undefined) {
      resolvedUrl = resolvedUrl.replace(match[0], varValue);
    }
  }

  // Then validate the resolved URL
  return validateURL(resolvedUrl, options);
}

export default validateURL;
