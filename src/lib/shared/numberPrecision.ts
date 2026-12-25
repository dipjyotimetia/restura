/** A string literal, or a number literal outside one. */
const STRING_OR_NUMBER = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/**
 * Note for whole numbers in JSON text (or in one number field) that JavaScript
 * cannot hold exactly, or null. MCP arguments and Socket.IO payloads travel as
 * parsed values (over IPC and into their client library), so such a number is
 * sent rounded.
 */
export function roundedNumberNote(text: string): string | null {
  for (const [literal] of text.matchAll(STRING_OR_NUMBER)) {
    if (!/^-?\d+$/.test(literal)) continue;
    const sent = Number(literal);
    if (Number.isSafeInteger(sent) || !Number.isFinite(sent)) continue;
    if (BigInt(literal) === BigInt(sent)) continue;
    return `${literal} is too large to send exactly: it goes out as ${BigInt(sent)}. If the server accepts text, send it in quotes.`;
  }
  return null;
}
