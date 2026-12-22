/**
 * Skips persist writes that would store exactly what is already stored.
 *
 * zustand calls `setItem` after every state change, including changes to state
 * a store leaves out of its saved row. The streaming stores hit this hardest:
 * each batch of messages (up to ten a second) encrypted and rewrote the same
 * connection settings.
 */

/** Larger rows are always written: comparing them would cost a big extra read. */
const MAX_COMPARED_CHARS = 256 * 1024;

interface RowReader {
  get: (name: string) => PromiseLike<unknown>;
}

/** One per adapter. Remembers the last value this tab wrote to each row. */
export function createUnchangedWrites(table: () => RowReader) {
  const written = new Map<string, { json: string; stored: string }>();
  return {
    /**
     * True when `json` is what this tab last wrote AND the row still holds that
     * very write. Reading the row back means nothing has to invalidate this:
     * a delete, an import or another tab's write simply no longer matches.
     */
    async alreadyStored(name: string, json: string): Promise<boolean> {
      const last = written.get(name);
      if (last?.json !== json) return false;
      try {
        const row = (await table().get(name)) as { encryptedData?: string } | undefined;
        return row?.encryptedData === last.stored;
      } catch {
        return false; // Unreadable: let the write go ahead and report its own error.
      }
    },
    remember(name: string, json: string, stored: string): void {
      if (json.length <= MAX_COMPARED_CHARS) written.set(name, { json, stored });
      else written.delete(name);
    },
  };
}
