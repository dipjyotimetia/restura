/** What is in each encrypted store file, in the user's words. */
const STORE_CONTENTS: Record<string, string> = {
  'restura-encrypted-store': 'saved sign-in tokens and the key to your saved data',
  'restura-secret-handles': 'the secrets under Settings > Keychain secrets',
  'restura-vault': 'secret variables',
  'restura-external-secret-profiles': 'external secret manager profiles',
  'restura-mcp-stdio-consent': 'the local MCP servers you allowed',
};

/** Names a store file by what it holds; a file nobody described keeps its own name. */
export function storeContents(store: string): string {
  return STORE_CONTENTS[store] ?? store;
}
