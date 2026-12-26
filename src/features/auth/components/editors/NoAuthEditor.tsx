/** `inherited`: a folder without auth of its own, whose requests may still send one. */
export function NoAuthEditor({ inherited = false }: { inherited?: boolean | undefined }) {
  if (!inherited) return null;
  return (
    <p className="py-6 text-center text-sp-13 text-sp-muted">
      Inherited from the folder above or the collection
    </p>
  );
}
