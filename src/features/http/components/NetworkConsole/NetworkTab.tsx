'use client';

import { Network } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { useShallow } from 'zustand/react/shallow';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { type CodeGeneratorType, codeGenerators } from '@/lib/shared/codeGenerators';
import { FORM_DATA_LANGUAGES } from '@/lib/shared/codeGenerators/prepare';
import { CONSOLE_REDACTED } from '@/lib/shared/console-sanitization';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import {
  entryToCodeForm,
  entryToCodeRequest,
  entryToCurl,
  entryToGraphqlRequest,
  entryToGrpcRequest,
  entryToHttpRequest,
  getConsoleEntryActions,
  useConsoleStore,
} from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { McpRequest } from '@/types';
import NetworkEntryDetail from './NetworkEntryDetail';
import NetworkEntryList from './NetworkEntryList';
import { DRAFT_CREDENTIALS_NOTE, openHttpDraft } from './openDraft';
import { useNetworkFilters } from './useNetworkFilters';

// Opened on demand, so they stay out of the entry chunk.
const EntryCompareDialog = lazyComponent(() => import('./EntryCompareDialog'));
const EntryExpandDialog = lazyComponent(() => import('./EntryExpandDialog'));

export default function NetworkTab() {
  // This tab intentionally subscribes only to its store slice. Frames can update
  // many times per second and must not re-run the list derivations below.
  const {
    entries,
    selectedEntryId,
    selectEntry,
    searchFilter,
    setSearchFilter,
    statusFilter,
    setStatusFilter,
    protocolFilter,
    setProtocolFilter,
    runFilter,
    setRunFilter,
    removeEntry,
    togglePin,
  } = useConsoleStore(
    useShallow((state) => ({
      entries: state.entries,
      selectedEntryId: state.selectedEntryId,
      selectEntry: state.selectEntry,
      searchFilter: state.searchFilter,
      setSearchFilter: state.setSearchFilter,
      statusFilter: state.statusFilter,
      setStatusFilter: state.setStatusFilter,
      protocolFilter: state.protocolFilter,
      setProtocolFilter: state.setProtocolFilter,
      runFilter: state.runFilter,
      setRunFilter: state.setRunFilter,
      removeEntry: state.removeEntry,
      togglePin: state.togglePin,
    }))
  );
  const openTab = useRequestStore((state) => state.openTab);
  const openTabWithMode = useRequestStore((state) => state.openTabWithMode);
  const updateRequestForTab = useRequestStore((state) => state.updateRequestForTab);
  const createMcpConnection = useMcpStore((state) => state.createConnection);
  const appendMcpLog = useMcpStore((state) => state.appendLog);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareDialogOpen, setCompareDialogOpen] = useState(false);
  const [expandOpen, setExpandOpen] = useState(false);

  const filters = useNetworkFilters({
    entries,
    searchFilter,
    statusFilter,
    protocolFilter,
    runFilter,
  });
  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.id === selectedEntryId),
    [entries, selectedEntryId]
  );
  const compareEntries = useMemo(
    () =>
      compareIds
        .map((id) => entries.find((entry) => entry.id === id))
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry)),
    [compareIds, entries]
  );

  const toggleCompare = (id: string) => {
    setCompareIds((selected) => {
      // Entries removed or cleared since then must not take up one of the two places.
      const previous = selected.filter((current) => entries.some((entry) => entry.id === current));
      if (previous.includes(id)) return previous.filter((current) => current !== id);
      return previous.length >= 2 ? [previous[1]!, id] : [...previous, id];
    });
  };

  const handleCopyAsCode = async (generatorKey: CodeGeneratorType) => {
    if (!selectedEntry || !getConsoleEntryActions(selectedEntry).copyCode) return;
    try {
      const request = entryToCodeRequest(selectedEntry);
      if (!request) return;
      const form = entryToCodeForm(selectedEntry);
      if (form && !FORM_DATA_LANGUAGES.has(generatorKey)) {
        toast.error(`${codeGenerators[generatorKey].name} snippets can't hold a multipart body`, {
          description: 'Copy it as cURL, Python or JavaScript instead.',
        });
        return;
      }
      const code = codeGenerators[generatorKey].generate({
        request,
        resolvedUrl: request.url,
        resolvedHeaders: form?.headers ?? selectedEntry.request.headers,
        resolvedParams: {}, // the captured URL already has its query
        ...(form && { formData: form.formData }),
      });
      await navigator.clipboard.writeText(code);
      toast.success(`Copied as ${codeGenerators[generatorKey].name}`);
    } catch (error) {
      toast.error(`Failed to copy: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  };

  const handleOpenSafeDraft = () => {
    if (!selectedEntry) return;
    const draft = selectedEntry.nativeDraft;
    if (!draft) return;

    if (draft.kind === 'http') {
      const request = entryToHttpRequest(selectedEntry);
      if (!request) return;
      openHttpDraft(request);
      return;
    }

    if (draft.kind === 'graphql') {
      const request = entryToGraphqlRequest(selectedEntry);
      if (!request) return;
      const tabId = openTabWithMode('graphql');
      updateRequestForTab(tabId, request);
      toast.success('Opened safe GraphQL draft', { description: DRAFT_CREDENTIALS_NOTE });
      return;
    }

    if (draft.kind === 'grpc') {
      const request = entryToGrpcRequest(selectedEntry);
      if (!request) return;
      openTab(request, { switchTo: true });
      toast.success('Opened gRPC draft', {
        description: `Load reflection or a proto first. ${DRAFT_CREDENTIALS_NOTE}`,
      });
      return;
    }

    const connectionId = createMcpConnection(
      draft.url,
      draft.transport,
      Object.entries(draft.headers).map(([key, value]) => ({
        id: uuidv4(),
        key,
        value,
        enabled: !value.includes(CONSOLE_REDACTED),
      }))
    );
    if (draft.method) {
      appendMcpLog(connectionId, {
        method: draft.method,
        ...(draft.params !== undefined && { params: draft.params }),
        error: 'Captured console evidence — not invoked.',
        durationMs: 0,
      });
    }
    const request: McpRequest = {
      id: uuidv4(),
      name: 'Console MCP Draft',
      type: 'mcp',
      url: draft.url,
      transport: draft.transport,
      headers: Object.entries(draft.headers).map(([key, value]) => ({
        id: uuidv4(),
        key,
        value,
        enabled: !value.includes(CONSOLE_REDACTED),
      })),
      auth: { type: 'none' },
    };
    openTab(request, { switchTo: true });
    toast.success('Created disconnected MCP draft', { description: DRAFT_CREDENTIALS_NOTE });
  };

  const handleCopyCurl = async () => {
    if (!selectedEntry || !getConsoleEntryActions(selectedEntry).copyCode) return;
    try {
      await navigator.clipboard.writeText(entryToCurl(selectedEntry));
      toast.success('Copied as cURL');
    } catch {
      toast.error('Failed to copy');
    }
  };

  if (entries.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground py-8">
        <Network className="h-6 w-6 mb-2.5 text-sp-dim" />
        <p className="font-medium text-sm">No requests yet</p>
        <p className="text-xs mt-1">Send a request to see it here</p>
      </div>
    );
  }

  return (
    <div className="flex h-full max-sm:flex-col">
      <NetworkEntryList
        {...filters}
        compareIds={compareIds}
        protocolFilter={protocolFilter}
        removeEntry={removeEntry}
        runFilter={runFilter}
        searchFilter={searchFilter}
        selectedEntryId={selectedEntryId}
        selectEntry={selectEntry}
        setProtocolFilter={setProtocolFilter}
        setRunFilter={setRunFilter}
        setSearchFilter={setSearchFilter}
        setStatusFilter={setStatusFilter}
        statusFilter={statusFilter}
        toggleCompare={toggleCompare}
        togglePin={togglePin}
        totalCount={entries.length}
      />
      <div className="flex-1 min-w-0 min-h-0">
        <NetworkEntryDetail
          compareCount={compareEntries.length}
          entry={selectedEntry}
          onCompare={() => setCompareDialogOpen(true)}
          onCopyAsCode={handleCopyAsCode}
          onCopyCurl={handleCopyCurl}
          onExpand={() => setExpandOpen(true)}
          onOpenSafeDraft={handleOpenSafeDraft}
        />
      </div>
      {compareDialogOpen && (
        <EntryCompareDialog
          open
          onOpenChange={setCompareDialogOpen}
          left={compareEntries[0] ?? null}
          right={compareEntries[1] ?? null}
        />
      )}
      {expandOpen && (
        <EntryExpandDialog open onOpenChange={setExpandOpen} entry={selectedEntry ?? null} />
      )}
    </div>
  );
}
