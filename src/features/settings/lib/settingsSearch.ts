import { SHORTCUTS } from '@/lib/shared/shortcuts';
import type { SectionId, SettingsSectionDefinition } from '../types';

/**
 * What the settings filter finds in each section: the titles of its settings
 * (`settingsSearch.test.tsx` renders the sections and fails when one is missing
 * here) and other words for them.
 */
const SEARCH_TERMS: Record<SectionId, readonly string[]> = {
  general: [
    'Layout orientation',
    'horizontal vertical split side by side stacked',
    'Privacy',
    'Send crash and error reports',
    'telemetry analytics',
    'Turn on collection sync & sharing',
    'share links s3 bucket folder sync icloud dropbox onedrive syncthing nextcloud',
  ],
  appearance: [
    'Accent color',
    'colour',
    'Match accent to protocol',
    'Theme',
    'Color scheme',
    'dark light system mode',
    'Density',
    'compact comfortable spacing',
  ],
  requests: [
    'Timeouts',
    'Default timeout',
    'Responses',
    'Response size limit',
    'max large body mb',
    'Redirects & TLS',
    'Follow redirects',
    'Max redirects',
    'Follow original HTTP method',
    'Follow Authorization header',
    'Remove Referer on redirect',
    'Verify SSL certificates',
    'validation self-signed',
    'URL & cookies',
    'Encode URL automatically',
    'percent encoding',
    'Disable cookie jar',
    'Stored cookies',
    'manage cookies',
    'gRPC',
    'Unknown request fields',
    'TLS (advanced)',
    'Use server cipher suite order',
    'Minimum TLS version',
    'Cipher suites',
    'History',
    'Auto-save history',
    'Max history items',
  ],
  proxy: [
    'Outbound proxy',
    'Enable proxy',
    'Type',
    'system http https socks socks4 socks5',
    'PAC file address',
    'Host',
    'Port',
    'Authentication',
    'Sign-in method',
    'basic ntlm kerberos negotiate',
    'Username',
    'Password',
    'Bypass list',
    'no_proxy exclude hosts',
  ],
  certificates: [
    'Client certificate (mTLS)',
    'Custom CA certificate',
    'Per-domain client certificates',
    'Per-domain CA certificates',
    'ssl tls pfx p12 pem key passphrase root authority',
  ],
  security: [
    'Outbound targets',
    'Allow localhost',
    'loopback 127.0.0.1',
    'Allow private / internal IPs',
    'lan network address ssrf',
  ],
  secrets: [
    'Stored handles',
    'External cloud profiles',
    'vault password aws secrets manager google secret manager azure key vault',
  ],
  ai: [
    'assistant llm chat',
    'Active provider',
    'OpenAI Anthropic OpenRouter Ollama local OpenAI-compatible',
    'API key',
    'Base URL',
    'model',
    'Conversation history',
    'Semantic assertions (rs.judge)',
    'Enable LLM judge',
    'Judge provider',
    'Judge model',
    'Redact before judging',
  ],
  mcp: [
    'model context protocol agents tools claude cursor codex',
    'Enable MCP server',
    'Approvals',
    'Redact responses',
    'Request history',
    'Collections agents may use',
    'New collections',
    'Environments agents may use',
    'New environments',
    'Connect an agent',
    'Activity',
  ],
  data: [
    'Storage usage',
    'Backup',
    'Export data',
    'Import data',
    'restore',
    'Danger zone',
    'Clear all data',
    'Secure delete',
    'wipe erase remove',
    'Browser capture bridge',
    'chrome extension',
  ],
  updates: [
    'Automatic updates',
    'Desktop auto-update',
    'Download updates automatically',
    'Release channel',
    'stable beta',
    'Check for updates',
    'Current version',
    'Release notes',
    'changelog',
  ],
  shortcuts: ['keyboard keys bindings hotkeys', ...SHORTCUTS.map((s) => `${s.group} ${s.label}`)],
  about: [
    'version license desktop app',
    'Resources',
    'GitHub repository',
    'Documentation',
    'Privacy policy',
  ],
};

/** Lower is better; undefined: no match. */
function rank(section: SettingsSectionDefinition, query: string): number | undefined {
  const label = section.label.toLowerCase();
  if (label.includes(query)) return 0;
  const terms = SEARCH_TERMS[section.id].map((term) => term.toLowerCase());
  if (terms.some((term) => term.includes(query))) return 1;
  const words = query.split(/\s+/);
  if (terms.some((term) => words.every((word) => term.includes(word)))) return 2;
  const all = [label, ...terms].join(' ');
  return words.every((word) => all.includes(word)) ? 3 : undefined;
}

/** Sections that hold every word of the query, best match first. */
export function filterSettingsSections(
  query: string,
  sections: readonly SettingsSectionDefinition[]
): SettingsSectionDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...sections];
  return sections
    .flatMap((section) => {
      const found = rank(section, q);
      return found === undefined ? [] : [{ section, found }];
    })
    .sort((a, b) => a.found - b.found)
    .map(({ section }) => section);
}
