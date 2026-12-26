/** `inherited`: a folder without auth of its own, whose requests may still send one. */
export function NoAuthEditor({ inherited = false }: { inherited?: boolean | undefined }) {
  return (
    <p className="py-6 text-center text-sp-13 text-sp-muted">
      {inherited ? 'Inherited from the folder above or the collection' : 'No authentication'}
    </p>
  );
}
