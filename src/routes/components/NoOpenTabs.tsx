import { FolderOpen } from 'lucide-react';
import { ProtocolButtonList } from '@/components/shared/ProtocolPicker';
import { Button } from '@/components/ui/button';
import { Floater } from '@/components/ui/spatial';
import type { RequestMode } from '@/types';

interface NoOpenTabsProps {
  onNewRequest: (mode: RequestMode) => void;
  onOpenImport: () => void;
}

/** Workspace shown after every tab is closed, so the pane is never blank. */
export function NoOpenTabs({ onNewRequest, onOpenImport }: NoOpenTabsProps) {
  return (
    <Floater
      radius="panel"
      elevation="float-lg"
      className="flex-1 m-2 flex flex-col items-center justify-center gap-5 px-6 text-center"
    >
      <div className="space-y-1">
        <h2 className="text-sp-13 font-medium text-sp-text">No open requests</h2>
        <p className="text-sp-12 text-sp-muted">
          Start a new request, or pick one from the sidebar.
        </p>
      </div>
      {/* Same picker as the tab strip's "+": one order, full names, and
          desktop-only modes visible (badged) on web. */}
      <ProtocolButtonList onSelect={onNewRequest} className="max-w-lg justify-center" />
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="ghost" size="sm" className="gap-2" onClick={onOpenImport}>
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
          Import a collection
        </Button>
      </div>
    </Floater>
  );
}
