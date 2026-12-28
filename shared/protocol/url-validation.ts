const PRIVATE_IPV4_RANGES: Array<RegExp> = [
  /^127\./, // 127.0.0.0/8 loopback
  /^10\./, // 10.0.0.0/8 RFC1918
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // 172.16.0.0/12 RFC1918
  /^192\.168\./, // 192.168.0.0/16 RFC1918
  /^169\.254\./, // 169.254.0.0/16 link-local
  /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./, // 100.64.0.0/10 CGNAT
  /^0\./, // 0.0.0.0/8 this-network
];

const BLOCKED_HOSTNAMES = [
  'localhost',
  'local',
  'internal',
  'metadata',
  'metadata.google.internal',
  '169.254.169.254',
  'instance-data',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc',
];

/**
 * Private-namespace suffixes (mDNS `.local`, Docker/cluster `.internal`, and so
 * `*.svc.cluster.local`). These name private infrastructure, so they follow
 * `allowPrivateIPs` exactly like the RFC1918 ranges do. Not here, so blocked
 * unconditionally: cloud-metadata names (`isCloudMetadataHost`) and the
 * Kubernetes API server names (`kubernetes`, `kubernetes.default[.svc]`), an
 * SSRF target like the metadata service — broker guards always pass
 * `allowPrivateIPs: true` and must still refuse it.
 */
const PRIVATE_NAMESPACE_HOSTNAMES = new Set(['local', 'internal']);

/**
 * A path segment that is itself a `javascript:` URI or a `data:<type>/<subtype>`
 * URI. Matched per segment so AIP-136 custom methods
 * (`/v1/users/42/metadata:batchUpdate`, `/v1/data:query`) are not caught.
 */
const MALICIOUS_PATH_SEGMENT_RE = /(?:^|\/)\s*(?:javascript:|data:[\w.+-]+\/[\w.+-]+)/i;

function hasMaliciousPathSegment(pathname: string): boolean {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // malformed escapes: check the raw path
  }
  return MALICIOUS_PATH_SEGMENT_RE.test(pathname) || MALICIOUS_PATH_SEGMENT_RE.test(decoded);
}

const ALLOWED_SCHEMES = ['http:', 'https:'];

export interface URLValidationResult {
  valid: boolean;
  error?: string;
  warnings?: string[];
}

export interface URLValidationOptions {
  allowPrivateIPs?: boolean;
  allowLocalhost?: boolean;
  allowedSchemes?: string[];
  blockedHostnames?: string[];
  maxUrlLength?: number;
}

function stripBrackets(addr: string): string {
  return addr.replace(/^\[|\]$/g, '');
}

function stripV4MappedPrefix(addr: string): string {
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
}

/**
 * Special-use IPv4 ranges (RFC 6890 registry) that are never a legitimate
 * public upstream. Matched only against a strict dotted-quad so DNS names
 * that merely start with digits (`240.example.com`) are unaffected.
 *   - 192.0.0.0/24   IETF protocol assignments (incl. 192.0.0.170/171 NAT64 discovery)
 *   - 198.18.0.0/15  benchmarking — also the "fake-IP" pool of Clash/sing-box
 *                    style resolvers, which a local proxy maps to arbitrary hosts
 *   - 224.0.0.0/4    multicast
 *   - 240.0.0.0/4    reserved, incl. 255.255.255.255 limited broadcast
 * TEST-NETs (192.0.2/24, 198.51.100/24, 203.0.113/24) are deliberately NOT
 * here: they are unroutable but harmless, and widely used as "public" fixtures.
 */
const SPECIAL_USE_IPV4_RANGES: Array<RegExp> = [
  /^192\.0\.0\./,
  /^198\.1[89]\./,
  /^(?:22[4-9]|23\d)\./,
  /^(?:24\d|25[0-5])\./,
];

const DOTTED_QUAD = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function isPrivateIPv4(addr: string): boolean {
  // Only a strict dotted-quad is an IPv4 literal; a DNS name such as
  // `10.api.example.com` merely starts like one (DNS guards cover names that
  // resolve privately).
  if (!DOTTED_QUAD.test(addr)) return false;
  for (const re of PRIVATE_IPV4_RANGES) {
    if (re.test(addr)) return true;
  }
  for (const re of SPECIAL_USE_IPV4_RANGES) {
    if (re.test(addr)) return true;
  }
  return false;
}

/** Dotted-quad from two IPv6 hextets. */
export function v4FromHextets(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/** Teredo 2001:0000::/32 (RFC 4380). */
function isTeredo(groups: number[]): boolean {
  return groups[0] === 0x2001 && groups[1] === 0;
}

/** Teredo client IPv4: the last 32 bits, XOR-obfuscated with 0xffffffff. */
function teredoClientV4(groups: number[]): string {
  return v4FromHextets(~(groups[6] ?? 0) & 0xffff, ~(groups[7] ?? 0) & 0xffff);
}

/** Local-use IPv4/IPv6 translation prefix 64:ff9b:1::/48 (RFC 8215). */
function isLocalUseNat64(groups: number[]): boolean {
  return groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001;
}

/**
 * Expand a (possibly compressed) IPv6 string into 8 hextet groups.
 * Returns null if the input is not a valid IPv6 address. Handles embedded
 * IPv4 forms (e.g. `::ffff:127.0.0.1`) by folding the dotted-quad into the
 * final two hextets.
 */
export function expandIPv6(addr: string): number[] | null {
  if (!/^[0-9a-fA-F:.]+$/.test(addr)) return null;

  let s = addr;
  // Handle embedded IPv4 (e.g. ::ffff:127.0.0.1 → ::ffff:7f00:1)
  const dotted = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const prefix = dotted[1]!;
    const ipv4 = dotted[2]!;
    const parts = ipv4.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = (((parts[0]! << 8) | parts[1]!) >>> 0).toString(16);
    const lo = (((parts[2]! << 8) | parts[3]!) >>> 0).toString(16);
    s = `${prefix}${hi}:${lo}`;
  }

  const sides = s.split('::');
  if (sides.length > 2) return null;

  const leftStr = sides[0] ?? '';
  const rightStr = sides[1];
  const left = leftStr === '' ? [] : leftStr.split(':');
  const right = rightStr === undefined || rightStr === '' ? [] : rightStr.split(':');

  // No "::" abbreviation: must already be 8 groups.
  if (sides.length === 1) {
    if (left.length !== 8) return null;
  } else {
    if (left.length + right.length > 7) return null;
  }

  const fillCount = sides.length === 2 ? 8 - left.length - right.length : 0;
  const groups = [...left, ...Array(fillCount).fill('0'), ...right];
  if (groups.length !== 8) return null;

  const nums: number[] = [];
  for (const g of groups) {
    if (g.length === 0 || g.length > 4 || !/^[0-9a-fA-F]+$/.test(g)) return null;
    const n = parseInt(g, 16);
    if (!Number.isFinite(n) || n < 0 || n > 0xffff) return null;
    nums.push(n);
  }
  return nums;
}

function isPrivateIPv6Groups(groups: number[]): boolean {
  // :: (unspecified)
  if (groups.every((g) => g === 0)) return true;
  // ::1 (loopback)
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;

  // Teredo tunnels (2001::/32) and the local-use NAT64 prefix (64:ff9b:1::/48)
  // relay to arbitrary IPv4 targets — including internal ones — through
  // infrastructure we can't inspect; never a plain public upstream.
  if (isTeredo(groups) || isLocalUseNat64(groups)) return true;
  // Multicast ff00::/8.
  if (((groups[0] ?? 0) & 0xff00) === 0xff00) return true;

  // Any embedded-IPv4 form (v4-mapped / SIIT / 6to4 / NAT64) → re-check as IPv4.
  const embeddedV4 = embeddedV4FromGroups(groups);
  if (embeddedV4) return isPrivateIPv4(embeddedV4);

  const g0 = groups[0]!;
  // ULA fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // Deprecated site-local fec0::/10
  if ((g0 & 0xffc0) === 0xfec0) return true;

  return false;
}

/** The name to look up: `*.localhost` is this computer (RFC 6761), but not every system knows it. */
export function loopbackName(hostname: string): string {
  return /\.localhost\.?$/i.test(hostname) ? 'localhost' : hostname;
}

/**
 * True when the address is loopback OR localhost-equivalent: the `127.0.0.0/8`
 * range, `::1`, the unspecified `0.0.0.0` / `::` (which the kernel routes to the
 * local host on `connect`), or an IPv4-mapped/6to4/NAT64 form wrapping any of
 * those. A strict subset of {@link isPrivateAddress}. Used to gate loopback
 * separately from other private ranges so a caller (Electron) can permit
 * RFC-1918/LAN targets while still blocking loopback when localhost is disabled
 * — without a `0.0.0.0`/`::` bypass.
 */
export function isLoopbackAddress(hostname: string): boolean {
  const stripped = stripBrackets(hostname);
  const v4 = stripV4MappedPrefix(stripped);
  if (v4 === 'localhost') return true;
  // 0.0.0.0 is the unspecified address; connecting to it reaches the local host,
  // so it's localhost-equivalent for SSRF purposes.
  if (v4 === '0.0.0.0') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4)) return true;
  if (stripped.includes(':')) {
    const groups = expandIPv6(stripped);
    if (groups) {
      // ::1 (loopback) and :: (unspecified) — both localhost-equivalent.
      if (groups.slice(0, 7).every((g) => g === 0) && (groups[7] === 0 || groups[7] === 1))
        return true;
      const embedded = embeddedV4FromGroups(groups);
      if (embedded && (/^127\./.test(embedded) || embedded === '0.0.0.0')) return true;
    }
  }
  return false;
}

export function isPrivateAddress(hostname: string): boolean {
  const stripped = stripBrackets(hostname);
  const v4Normalized = stripV4MappedPrefix(stripped);

  if (v4Normalized === 'localhost' || v4Normalized === '127.0.0.1') {
    return true;
  }

  if (isPrivateIPv4(v4Normalized)) return true;

  if (stripped.includes(':')) {
    const groups = expandIPv6(stripped);
    if (groups) return isPrivateIPv6Groups(groups);
  }

  return false;
}

/** Extract an embedded IPv4 (v4-mapped / 6to4 / NAT64) from IPv6 groups, else null. */
function embeddedV4FromGroups(groups: number[]): string | null {
  const g0 = groups[0]!;
  const g1 = groups[1]!;
  const g2 = groups[2]!;
  const g3 = groups[3]!;
  const g4 = groups[4]!;
  const g5 = groups[5]!;
  const g6 = groups[6]!;
  const g7 = groups[7]!;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
  }
  // SIIT IPv4-translated ::ffff:0:0/96 (RFC 6052/7915), e.g. `::ffff:0:127.0.0.1`.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return v4FromHextets(g6, g7);
  }
  // Deprecated IPv4-compatible ::/96 (`::a.b.c.d`). `::` and `::1` are handled
  // as unspecified / loopback by the callers, so they are not decoded here.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && g7 <= 1) return null;
    return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
  }
  if (g0 === 0x2002) {
    return `${(g1 >> 8) & 0xff}.${g1 & 0xff}.${(g2 >> 8) & 0xff}.${g2 & 0xff}`;
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
  }
  // Local-use NAT64 64:ff9b:1::/48 — the /96 layout carries the IPv4 in the
  // last 32 bits (the prefix itself is always private; see isPrivateIPv6Groups).
  if (isLocalUseNat64(groups)) return v4FromHextets(g6, g7);
  return null;
}

/** Dotted-quad for an IPv4 or IPv4-embedded-IPv6 (mapped/6to4/NAT64) address, else null. */
function effectiveIPv4(address: string): string | null {
  const stripped = stripBrackets(address);
  const v4 = stripV4MappedPrefix(stripped);
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v4)) return v4;
  if (stripped.includes(':')) {
    const groups = expandIPv6(stripped);
    if (groups) return embeddedV4FromGroups(groups);
  }
  return null;
}

/**
 * True for the whole link-local space: `169.254.0.0/16` (which carries cloud
 * metadata AND container credential endpoints such as ECS `169.254.170.2`) and
 * IPv6 `fe80::/10`, including IPv4-mapped/6to4/NAT64 wrappers of the former.
 */
export function isLinkLocalAddress(address: string): boolean {
  const v4 = effectiveIPv4(address);
  if (v4) return /^169\.254\./.test(v4);
  const stripped = stripBrackets(address);
  if (stripped.includes(':')) {
    const groups = expandIPv6(stripped);
    if (groups) return (groups[0]! & 0xffc0) === 0xfe80;
  }
  return false;
}

/** True for RFC1918 space (10/8, 172.16/12, 192.168/16), including IPv4-wrapped IPv6 forms. */
export function isRfc1918Address(address: string): boolean {
  const v4 = effectiveIPv4(address);
  return v4 !== null && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(v4);
}

/**
 * Metadata / credential endpoints reachable from a cloud instance or container.
 * Exact addresses rather than all of `169.254.0.0/16`: link-local can be a
 * legitimate target for self-hosters under `ALLOW_PRIVATE_IPS`, but these
 * never are.
 */
const CLOUD_METADATA_IPV4 = new Set([
  '169.254.169.254', // AWS / Azure / GCP / DigitalOcean / OpenStack instance metadata
  '169.254.170.2', // AWS ECS task-role credentials
  '169.254.169.253', // AWS VPC DNS resolver (Route 53 Resolver)
  '169.254.169.123', // AWS Time Sync
  '100.100.100.200', // Alibaba Cloud metadata
  '168.63.129.16', // Azure WireServer (host goal state, extension config) — a public IP
  '192.0.0.192', // Oracle Cloud (OCI) instance metadata
]);
// AWS (fd00:ec2::254, Nitro fd00:ec2::23) and GCE (fd20:ce::254) IPv6
// metadata endpoints, compared as expanded groups so every textual form matches.
const CLOUD_METADATA_IPV6_GROUPS: readonly (readonly number[])[] = [
  [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254],
  [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0023],
  [0xfd20, 0x00ce, 0, 0, 0, 0, 0, 0x0254],
];
const CLOUD_METADATA_HOSTNAMES = ['metadata.google.internal', 'metadata', 'instance-data'];

/**
 * Cloud-instance metadata / credential endpoints: the addresses in
 * `CLOUD_METADATA_IPV4` / `CLOUD_METADATA_IPV6_GROUPS` (including
 * IPv4-mapped/6to4/NAT64/Teredo wrappers and trailing-dot forms) and the
 * well-known metadata hostnames. Blocked UNCONDITIONALLY — even where private
 * IPs are otherwise permitted (Kafka/MQTT broker guards, the pinned
 * ws/socket.io/mcp transports that don't run `validateURL`) — because reaching
 * the metadata service is the canonical SSRF objective.
 */
export function isCloudMetadataHost(hostname: string): boolean {
  const h = stripBrackets(hostname).toLowerCase().replace(/\.+$/, '');
  if (CLOUD_METADATA_IPV4.has(stripV4MappedPrefix(h))) return true;
  if (h.includes(':')) {
    const groups = expandIPv6(h);
    const embedded = groups ? embeddedV4FromGroups(groups) : null;
    if (embedded && CLOUD_METADATA_IPV4.has(embedded)) return true;
    if (groups && isTeredo(groups) && CLOUD_METADATA_IPV4.has(teredoClientV4(groups))) return true;
    if (groups && CLOUD_METADATA_IPV6_GROUPS.some((m) => m.every((g, i) => g === groups[i]))) {
      return true;
    }
  }
  return CLOUD_METADATA_HOSTNAMES.some((n) => h === n || h.endsWith(`.${n}`));
}

/**
 * Canonicalise inet_aton-style IPv4 hosts (`2130706433`, `127.1`, `0x7f.1`,
 * octal parts) to dotted-quad. The WHATWG parser does this only for special
 * schemes (http/https/ws/wss); for others (kafka:, mqtt:) the host is left as-is
 * but the OS resolver still interprets it that way on connect. Returns the input
 * unchanged when it is not a numeric IPv4 form.
 */
function canonicalizeNumericIPv4(host: string): string {
  const part = '(?:0[xX][0-9a-fA-F]*|\\d+)';
  if (!new RegExp(`^${part}(?:\\.${part}){0,3}$`).test(host)) return host;
  const nums: number[] = [];
  for (const p of host.split('.')) {
    let n: number;
    if (/^0[xX]/.test(p)) n = p.length === 2 ? 0 : parseInt(p.slice(2), 16);
    else if (p.length > 1 && p.startsWith('0')) {
      if (!/^[0-7]+$/.test(p)) return host;
      n = parseInt(p, 8);
    } else n = Number(p);
    if (!Number.isFinite(n)) return host;
    nums.push(n);
  }
  const last = nums.pop()!;
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return host;
  let value = last;
  nums.forEach((n, i) => {
    value += n * 256 ** (3 - i);
  });
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');
}

/**
 * Percent-decode an opaque (non-special-scheme) host and apply the IDNA
 * mappings that matter for SSRF: NFKC folds full-width digits/letters
 * (`１２７` → `127`) and the ideographic / full-width / half-width full stops
 * (U+3002, U+FF0E, U+FF61) become `.`. Returns null on malformed
 * percent-encoding so the caller fails closed.
 */
function normalizeOpaqueHost(host: string): string | null {
  let decoded = host;
  if (host.includes('%')) {
    try {
      decoded = decodeURIComponent(host);
    } catch {
      return null;
    }
  }
  return decoded.normalize('NFKC').replace(/[。．｡]/g, '.');
}

/** Strip IPv6 brackets and lowercase so bracketed/unbracketed forms compare equal. */
function normalizeHostForCompare(host: string): string {
  return host.toLowerCase().replace(/^\[(.*)\]$/, '$1');
}

/**
 * The part of a request URL the SSRF guard checks: everything before the query
 * or fragment. The host and scheme the guard binds on end before the first
 * `?`/`#` in every WHATWG parse; the query (a long GraphQL GET document, say)
 * is bounded separately by `MAX_PROXY_URL_LENGTH`, not by the guard's
 * 2048-character cap.
 */
export function urlForValidation(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

export function validateURL(
  urlString: string,
  options: URLValidationOptions = {}
): URLValidationResult {
  const {
    allowPrivateIPs = false,
    allowLocalhost = false,
    allowedSchemes = ALLOWED_SCHEMES,
    blockedHostnames = BLOCKED_HOSTNAMES,
    maxUrlLength = 2048,
  } = options;

  const warnings: string[] = [];

  if (urlString.length > maxUrlLength) {
    return { valid: false, error: `URL exceeds maximum length of ${maxUrlLength} characters` };
  }

  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }

  if (!allowedSchemes.includes(url.protocol)) {
    return { valid: false, error: `Invalid URL scheme. Allowed: ${allowedSchemes.join(', ')}` };
  }

  // Non-special schemes (kafka:, mqtt:, …) get an OPAQUE host from the WHATWG
  // parser: no percent-decoding, no IDNA dot mapping, no IPv4 canonicalisation.
  // `kafka://%31%32%37.0.0.1` or `kafka://127。0。0。1` would then dodge every
  // string check below while a client library still dials loopback. Normalise
  // the way a special-scheme host would be (special-scheme hosts are already
  // normalised, so this is a no-op for them).
  const normalizedHost = normalizeOpaqueHost(url.hostname);
  if (normalizedHost === null) {
    return { valid: false, error: 'Invalid URL host encoding' };
  }

  // Strip a trailing FQDN-root dot before policy comparison — `metadata.x.`
  // resolves identically to `metadata.x` but would slip past the exact-string
  // blocklist below.
  let hostname = normalizedHost
    .toLowerCase()
    .replace(/\.+$/, '')
    // WHATWG URL keeps the brackets on IPv6 hosts (`[::1]`); strip them so the
    // loopback comparisons below see the bare address.
    .replace(/^\[(.*)\]$/, '$1');
  hostname = canonicalizeNumericIPv4(hostname);

  if (!allowLocalhost && isLoopbackAddress(hostname)) {
    return { valid: false, error: 'Localhost URLs are not allowed' };
  }

  // Cloud-metadata endpoints are refused unconditionally — even when private
  // IPs are otherwise allowed (broker/registry guards pass allowPrivateIPs:true)
  // and even via IPv4-mapped-IPv6 / trailing-dot forms that evade the blocklist.
  if (isCloudMetadataHost(hostname)) {
    return { valid: false, error: `Cloud metadata endpoint is blocked: ${hostname}` };
  }

  for (const blocked of blockedHostnames) {
    const b = canonicalizeNumericIPv4(normalizeHostForCompare(blocked));
    if (allowLocalhost && (b === 'localhost' || b === '127.0.0.1')) continue;
    if (allowPrivateIPs && PRIVATE_NAMESPACE_HOSTNAMES.has(b)) continue;
    if (hostname === b || hostname.endsWith(`.${b}`)) {
      return { valid: false, error: `Hostname "${hostname}" is blocked for security reasons` };
    }
  }

  if (!allowPrivateIPs) {
    const isLoopback = isLoopbackAddress(hostname);
    if (!(allowLocalhost && isLoopback) && isPrivateAddress(hostname)) {
      return { valid: false, error: `Private/internal IP addresses are not allowed: ${hostname}` };
    }
  }

  if (url.username || url.password) {
    warnings.push('URL contains credentials which may be logged or exposed');
  }

  if (hasMaliciousPathSegment(url.pathname)) {
    return { valid: false, error: 'URL path contains potentially malicious content' };
  }

  return { valid: true, ...(warnings.length > 0 ? { warnings } : {}) };
}

export interface ResolvedAddressOptions {
  allowLocalhost?: boolean;
  /**
   * If true, when the hostname is itself a literal IP address, allow private resolutions.
   * Used by Electron to permit the user-configured proxies and lab targets at
   * literal RFC1918 / link-local / loopback addresses they typed explicitly.
   */
  allowPrivateLiteralHost?: boolean;
  /**
   * When true, loopback addresses (127/8, ::1) are permitted ONLY via
   * `allowLocalhost` — `allowPrivateLiteralHost` does not open them. Electron
   * sets this so its two independent Settings → Security toggles ("allow
   * localhost" vs "allow private IPs") don't bleed into each other: enabling
   * private IPs must not silently re-open loopback when localhost is disabled.
   *
   * Defaults false to preserve the Worker/self-host single-switch model, where
   * `allowPrivateIPs` intentionally covers loopback too (see dns-guard-node.ts).
   * Cloud-metadata endpoints stay blocked regardless.
   */
  loopbackNeedsLocalhost?: boolean;
}

export function assertResolvedAddressAllowed(
  hostname: string,
  address: string,
  options: ResolvedAddressOptions = {}
): void {
  // Cloud-metadata addresses are refused unconditionally — the localhost and
  // private-literal carve-outs below must never expose the metadata service
  // (e.g. a `*.localhost` name, or a private-literal host, that resolves to
  // 169.254.169.254).
  if (isCloudMetadataHost(address)) {
    throw new Error(`Refusing to connect to cloud metadata address ${address}`);
  }

  if (!isPrivateAddress(address)) return;

  const lower = hostname.toLowerCase();
  const isAllowedLocalhost =
    options.allowLocalhost && (lower === 'localhost' || lower.endsWith('.localhost'));

  if (isAllowedLocalhost) return;

  // Loopback gate (Electron opt-in): when the caller keeps its localhost and
  // private-IP policies independent, loopback is permitted ONLY by
  // `allowLocalhost` — the broader `allowPrivateLiteralHost` carve-out must not
  // re-open it. Without this flag (Worker/self-host), loopback falls through to
  // the private-literal path below, matching the single-switch model.
  if (options.loopbackNeedsLocalhost && isLoopbackAddress(address)) {
    if (options.allowLocalhost) return;
    throw new Error(
      `Refusing to connect to loopback address ${address} for ${hostname}: localhost is disabled`
    );
  }

  if (options.allowPrivateLiteralHost) return;

  throw new Error(
    `DNS resolution for ${hostname} returned private address ${address}; refusing to connect`
  );
}
