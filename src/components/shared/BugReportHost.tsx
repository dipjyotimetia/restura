import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { BugReportScreenshot, BugReportSubmission } from '@/components/shared/BugReportDialog';
import {
  type BugReportDiagnostics,
  buildBugReportMarkdown,
  buildGitHubBugReportUrl,
} from '@/lib/shared/bug-report';
import {
  captureBugReportScreenshot,
  collectBugReportDiagnostics,
  copyBugReportScreenshot,
} from '@/lib/shared/bug-report-client';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { onMenuEvent, openExternalUrl } from '@/lib/shared/platform';

const OPEN_BUG_REPORT_EVENT = 'restura:open-bug-report';

export function openBugReport(): void {
  window.dispatchEvent(new Event(OPEN_BUG_REPORT_EVENT));
}

const BugReportDialog = lazyComponent(async () => {
  const module = await import('@/components/shared/BugReportDialog');
  return { default: module.BugReportDialog };
});

/** The "Report a bug" dialog, on every screen: from Help, the top bar or the palette. */
export function BugReportHost() {
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [bugReportScreenshot, setBugReportScreenshot] = useState<BugReportScreenshot>();
  const [bugReportDiagnostics, setBugReportDiagnostics] = useState<BugReportDiagnostics>();
  const [bugReportCaptureError, setBugReportCaptureError] = useState<string>();
  const [bugReportDiagnosticsError, setBugReportDiagnosticsError] = useState<string>();

  const open = useCallback(async () => {
    setBugReportScreenshot(undefined);
    setBugReportDiagnostics(undefined);
    setBugReportCaptureError(undefined);
    setBugReportDiagnosticsError(undefined);
    const [capture, diagnostics] = await Promise.allSettled([
      captureBugReportScreenshot(),
      collectBugReportDiagnostics(),
    ]);
    if (capture.status === 'fulfilled') {
      setBugReportScreenshot(capture.value.screenshot);
      setBugReportCaptureError(capture.value.error);
    } else {
      setBugReportCaptureError('Screenshot capture failed.');
    }
    if (diagnostics.status === 'fulfilled') {
      setBugReportDiagnostics(diagnostics.value);
    } else {
      setBugReportDiagnosticsError('Diagnostics could not be collected.');
    }
    setBugReportOpen(true);
  }, []);

  const handleOpenGitHubDraft = useCallback(async (submission: BugReportSubmission) => {
    let screenshotCopied = false;
    if (submission.screenshot) {
      try {
        await copyBugReportScreenshot(submission.screenshot.imageDataUrl);
        screenshotCopied = true;
      } catch (error) {
        toast.warning(
          error instanceof Error
            ? `${error.message} The issue draft will open without it.`
            : 'The screenshot could not be copied.'
        );
      }
    }
    const draft = {
      title: submission.title,
      description: submission.description,
      steps: submission.steps,
      expected: submission.expected,
      actual: submission.actual,
      ...(submission.diagnostics ? { diagnostics: submission.diagnostics } : {}),
      hasScreenshot: screenshotCopied,
    };
    const markdown = buildBugReportMarkdown(draft);
    try {
      await navigator.clipboard.writeText(markdown);
    } catch {
      toast.warning('The issue text could not be copied, but GitHub will still be prefilled.');
    }
    await openExternalUrl(buildGitHubBugReportUrl(draft));
    setBugReportOpen(false);
  }, []);

  useEffect(() => {
    const show = () => void open();
    const offMenu = onMenuEvent('menu:report-bug', show);
    window.addEventListener(OPEN_BUG_REPORT_EVENT, show);
    return () => {
      offMenu();
      window.removeEventListener(OPEN_BUG_REPORT_EVENT, show);
    };
  }, [open]);

  if (!bugReportOpen) return null;
  return (
    <BugReportDialog
      open
      onOpenChange={setBugReportOpen}
      screenshot={bugReportScreenshot}
      diagnostics={bugReportDiagnostics}
      captureError={bugReportCaptureError}
      diagnosticsError={bugReportDiagnosticsError}
      onOpenGitHubDraft={handleOpenGitHubDraft}
    />
  );
}
