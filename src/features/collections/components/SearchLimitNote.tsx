/** Says how many search matches the tree leaves out. */
export function SearchLimitNote({ hidden }: { hidden: number }) {
  if (hidden === 0) return null;
  return (
    <p role="status" className="px-3 py-2 text-sp-11 text-sp-dim">
      {hidden.toLocaleString('en-US')} more. Type more to narrow the search.
    </p>
  );
}
