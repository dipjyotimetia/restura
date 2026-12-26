import { Button } from '@/components/ui/button';

/** Workspace shown after every tab is closed, so the pane is never blank. */
export function NoOpenTabs({ onNewRequest }: { onNewRequest: () => void }) {
  return (
    <div className="m-auto flex flex-col items-center gap-4 p-6">
      <h2 className="text-sp-16 font-semibold text-sp-text">No open requests</h2>
      <Button onClick={onNewRequest}>New HTTP request</Button>
    </div>
  );
}
