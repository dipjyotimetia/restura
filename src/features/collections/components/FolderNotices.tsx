import { FolderProblemNotice } from './FolderProblemNotice';
import { UnreadableFilesNotice } from './UnreadableFilesNotice';

/** What the user has to know about a collection's folder, under the collection's name. */
export function FolderNotices(props: { collectionId: string; onGit: () => void }) {
  return (
    <>
      <FolderProblemNotice collectionId={props.collectionId} />
      <UnreadableFilesNotice {...props} />
    </>
  );
}
