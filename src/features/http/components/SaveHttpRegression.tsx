import { useState } from 'react';
import { toast } from 'sonner';
import { ActiveCompareWithPrevious } from '@/components/shared/CompareWithPrevious';
import { inFlightSends } from '@/features/http/hooks/inFlightSends';
import { getRegressionCapture } from '@/features/http/lib/regressionCapture';
import { useActiveTabField } from '@/store/selectors';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Response } from '@/types';

interface Props {
  tabId: string;
  responseId: string;
}

export function SaveHttpRegression({ tabId, responseId }: Props) {
  const capture = getRegressionCapture(tabId, responseId);
  const folder = useFileCollectionStore((s) =>
    capture ? s.fileCollections[capture.collectionId]?.directoryPath : undefined
  );
  const [expected, setExpected] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!capture || !folder || !window.electron?.fs?.saveHttpRegression) return null;
  const expectedStatus = Number(expected);
  const valid = /^[1-5][0-9]{2}$/.test(expected);

  async function save() {
    const api = window.electron?.fs?.saveHttpRegression;
    if (!api || !capture || !folder || !valid || saving) return;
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
      const saved = await api({
        collectionDirectory: folder,
        collectionId: capture.collectionId,
        requestId: capture.requestId,
        token: capture.token,
        expectedStatus,
      });
      if (saved) {
        setPreview(false);
        toast.success(
          `${saved.outcome === 'duplicate' ? 'Already saved' : 'Saved'} restura-regressions/${saved.fileName}`
        );
      } else {
        toast.error('Could not save to the scoped restura-regressions folder.');
      }
    } catch {
      toast.error('Could not save the regression case.');
    } finally {
      setSaving(false);
    }
  }

  if (!preview) {
    return (
      <button type="button" onClick={() => setPreview(true)}>
        Save as Regression
      </button>
    );
  }
  return (
    <fieldset aria-label="Regression preview">
      <p>Observed HTTP status: {capture.status}. No URL, headers or body will be saved.</p>
      <p>
        Destination: restura-regressions beside this collection folder. Restura will not stage or
        commit the file.
      </p>
      <label>
        Expected HTTP status
        <input
          inputMode="numeric"
          maxLength={3}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
        />
      </label>
      <button type="button" disabled={saving} onClick={() => setPreview(false)}>
        Cancel
      </button>
      <button type="button" disabled={!valid || saving} onClick={() => void save()}>
        Write regression case
      </button>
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
