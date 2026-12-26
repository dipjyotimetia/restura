/** "1 request", "3 requests". Pass the plural where adding an "s" is wrong. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
