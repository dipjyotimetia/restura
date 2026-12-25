import { FolderUp, Lock } from 'lucide-react';

/** `inherited`: a folder without auth of its own, whose requests may still send one. */
export function NoAuthEditor({ inherited = false }: { inherited?: boolean | undefined }) {
  const Icon = inherited ? FolderUp : Lock;
  return (
    <div className="flex flex-col items-center justify-center py-8 text-center">
      <div className="mb-2 inline-flex items-center justify-center h-9 w-9 rounded-full bg-sp-hover text-sp-dim">
        <Icon size={16} aria-hidden="true" />
      </div>
      <p className="text-sp-13 text-sp-muted font-medium">
        {inherited ? 'Inherited from the parent' : 'No authentication'}
      </p>
      <p className="text-sp-11 text-sp-dim mt-1 max-w-[260px]">
        {inherited
          ? 'Requests here use the authentication of the folder above, or of the collection.'
          : 'Choose an authentication method to configure credentials.'}
      </p>
    </div>
  );
}
