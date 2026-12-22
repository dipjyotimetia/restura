import { useState } from 'react';
import { toast } from 'sonner';
import { ActiveCompareWithPrevious } from '@/components/shared/CompareWithPrevious';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/spatial';
import { inFlightSends } from '@/features/http/hooks/inFlightSends';
import { getRegressionCapture } from '@/features/http/lib/regressionCapture';
import { useActiveTabField } from '@/store/selectors';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Response } from '@/types';
import type { SaveHttpRegressionRefusal } from '../../../electron/types/api/platform';

interface Props {
  tabId: string;
  responseId: string;
}

const REFUSALS: Record<SaveHttpRegressionRefusal, string> = {
  cancelled: '',
  'receipt-expired': 'This response is too old to save. Send the request again.',
  'folder-changed': 'You picked a different folder. Pick the collection folder itself.',
  'not-a-repository': 'This collection is not inside a Git repository.',
  'collection-is-repository-root':
    'Cases are saved beside the collection, so it has to sit in a subfolder of its repository.',
  'not-an-opencollection': 'This folder is not an OpenCollection collection.',
  'unsafe-destination': 'Restura cannot write to the restura-regressions folder here.',
  'different-case-exists': 'A different case already uses this file name. Nothing was overwritten.',
  'write-failed': 'Could not save the regression case.',
};

export function SaveHttpRegression({ tabId, responseId }: Props) {
  const capture = getRegressionCapture(tabId, responseId);
  const folder = useFileCollectionStore((s) =>
    capture ? s.fileCollections[capture.collectionId]?.directoryPath : undefined
  );
  const [expected, setExpected] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveCase = window.electron?.fs?.saveHttpRegression;
  if (!capture || !folder || !saveCase) return null;
  if (capture.requestPath === 'ambiguous') {
    return (
      <p className="max-w-64 text-sp-11 text-sp-dim">
        Another request in this collection has the same folder and name. Rename one to save it as a
        regression.
      </p>
    );
  }
  const requestPath = capture.requestPath;
  const expectedStatus = Number(expected);
  const valid = /^[1-5][0-9]{2}$/.test(expected);

  // Only reachable from the enabled Write button: the case is valid and not already saving.
  const save = async () => {
    const state = useRequestStore.getState();
    const tab = state.tabs.find((item) => item.id === tabId);
    const latestFolder =
      useFileCollectionStore.getState().fileCollections[capture.collectionId]?.directoryPath;
    if (
      state.activeTabId !== tabId ||
      inFlightSends.has(tabId) ||
      getRegressionCapture(tabId, tab?.response?.id) !== capture ||
      tab?.savedRequestId !== capture.requestId ||
      folder !== latestFolder
    ) {
      setPreview(false);
      toast.error('Response changed. Open a new regression preview.');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveCase({
        collectionDirectory: folder,
        requestPath,
        token: capture.token,
        expectedStatus,
      });
      if (saved.ok) {
        setPreview(false);
        toast.success(`${saved.outcome === 'duplicate' ? 'Already saved' : 'Saved'} ${saved.file}`);
      } else if (saved.reason !== 'cancelled') {
        toast.error(REFUSALS[saved.reason] || REFUSALS['write-failed']);
      }
    } catch {
      toast.error('Could not save the regression case.');
    } finally {
      setSaving(false);
    }
  };

  if (!preview) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setPreview(true)}>
        Save as Regression
      </Button>
    );
  }
  return (
    <fieldset
      aria-label="Regression preview"
      // Anchored to the response pane: the toolbar row is too short to hold it.
      className="absolute right-3 top-36 z-30 w-80 max-w-[calc(100%-1.5rem)] space-y-3 rounded-sp-card sp-overlay p-3 text-sp-12 text-sp-muted"
    >
      <p className="font-medium text-sp-text break-words">Request: {requestPath.join(' / ')}</p>
      <p>Observed HTTP status: {capture.status}. No URL, headers or body will be saved.</p>
      <p>
        Destination: a restura-regressions folder beside this collection, inside its Git repository.
        You confirm the folder and the exact file before anything is written. Restura will not stage
        or commit the file.
      </p>
      <label
        htmlFor="regression-expected-status"
        className="flex items-center justify-between gap-3 text-sp-text"
      >
        Expected HTTP status
        <TextField
          id="regression-expected-status"
          mono
          size="sm"
          className="w-20"
          inputMode="numeric"
          maxLength={3}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
        />
      </label>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => setPreview(false)}
        >
          Cancel
        </Button>
        <Button type="button" size="sm" disabled={!valid || saving} onClick={() => void save()}>
          Write regression case
        </Button>
      </div>
    </fieldset>
  );
}

export function HttpResponseRegressionActions({ response }: { response: Response }) {
  const tabId = useActiveTabField((tab) => tab?.id);
  const loading = useRequestStore((state) => state.isLoading);
  return (
    <>
      <ActiveCompareWithPrevious response={response} />
      {!loading && tabId && (
        <SaveHttpRegression key={response.id} tabId={tabId} responseId={response.id} />
      )}
    </>
  );
}
