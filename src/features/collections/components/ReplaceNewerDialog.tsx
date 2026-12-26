import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { useReplaceNewerPrompt } from '../lib/replaceNewerPrompt';

/** Asks before a tab's save replaces a version that changed on disk or in sync meanwhile. */
export function ReplaceNewerDialog() {
  const prompt = useReplaceNewerPrompt((s) => s.prompt);
  return (
    <ConfirmDialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) useReplaceNewerPrompt.setState({ prompt: null });
      }}
      title="Replace the newer version?"
      description={`"${prompt?.name ?? ''}" changed outside this tab after you started editing it. Saving replaces those changes. To see them first, cancel, close this tab without saving and open the request again.`}
      confirmText="Replace newer version"
      onConfirm={() => prompt?.onReplace()}
      variant="destructive"
    />
  );
}
