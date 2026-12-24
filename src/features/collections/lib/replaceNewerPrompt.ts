import { create } from 'zustand';

interface ReplaceNewerPrompt {
  name: string;
  onReplace: () => void;
}

/** The save waiting for the user to confirm it (rendered by ReplaceNewerDialog). */
export const useReplaceNewerPrompt = create<{ prompt: ReplaceNewerPrompt | null }>(() => ({
  prompt: null,
}));

export function askToReplaceNewer(prompt: ReplaceNewerPrompt): void {
  useReplaceNewerPrompt.setState({ prompt });
}
