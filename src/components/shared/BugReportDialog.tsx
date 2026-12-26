import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { type BugReportDiagnostics, buildBugReportMarkdown } from '@/lib/shared/bug-report';

export interface BugReportScreenshot {
  imageDataUrl: string;
}

export interface BugReportSubmission {
  title: string;
  description: string;
  steps: string;
  expected: string;
  actual: string;
  diagnostics?: BugReportDiagnostics;
  screenshot?: BugReportScreenshot;
}

interface BugReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  diagnostics?: BugReportDiagnostics;
  screenshot?: BugReportScreenshot;
  captureError?: string;
  diagnosticsError?: string;
  onOpenGitHubDraft: (submission: BugReportSubmission) => void | Promise<void>;
}

export function BugReportDialog({
  open,
  onOpenChange,
  diagnostics,
  screenshot,
  captureError,
  diagnosticsError,
  onOpenGitHubDraft,
}: BugReportDialogProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [steps, setSteps] = useState('');
  const [expected, setExpected] = useState('');
  const [actual, setActual] = useState('');
  const [includeScreenshot, setIncludeScreenshot] = useState(false);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(Boolean(diagnostics));
  const [validationError, setValidationError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      // The picture shows whatever the window shows, tokens included: the user opts in.
      setIncludeScreenshot(false);
      setIncludeDiagnostics(Boolean(diagnostics));
      setValidationError('');
    }
  }, [open, diagnostics]);

  useEffect(() => {
    if (open) setSubmitting(false);
  }, [open]);

  const handleOpenDraft = async () => {
    if (!title.trim() || !description.trim()) {
      setValidationError('Title and description are required.');
      return;
    }

    setValidationError('');
    setSubmitting(true);
    try {
      await onOpenGitHubDraft({
        title: title.trim(),
        description: description.trim(),
        steps,
        expected,
        actual,
        ...(includeDiagnostics && diagnostics ? { diagnostics } : {}),
        ...(includeScreenshot && screenshot ? { screenshot } : {}),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-w-2xl flex-col overflow-hidden max-sm:p-4"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>Report a bug</DialogTitle>
        </DialogHeader>

        {/* Only the form scrolls, so the submit row never drops below the fold. */}
        <div className="-mx-2 min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-1">
          <p className="rounded-sp-card bg-warning/10 px-3 py-2.5 text-sp-12 text-sp-text">
            The report is public. Leave out credentials and private data. Report security issues
            privately through GitHub Security Advisories.
          </p>

          <div className="grid gap-1.5">
            <Label htmlFor="bug-report-title">Title</Label>
            <Input
              id="bug-report-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={140}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="bug-report-description">Description</Label>
            <Textarea
              id="bug-report-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={4_000}
              className="min-h-24"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="bug-report-steps">Steps to reproduce</Label>
              <Textarea
                id="bug-report-steps"
                value={steps}
                onChange={(event) => setSteps(event.target.value)}
                className="min-h-24"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="bug-report-expected">Expected behavior</Label>
              <Textarea
                id="bug-report-expected"
                value={expected}
                onChange={(event) => setExpected(event.target.value)}
                className="min-h-24"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="bug-report-actual">Actual behavior</Label>
              <Textarea
                id="bug-report-actual"
                value={actual}
                onChange={(event) => setActual(event.target.value)}
                className="min-h-24"
              />
            </div>
          </div>

          <div className="space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <Label htmlFor="include-screenshot" className="text-sp-13 text-sp-text">
                    Include screenshot
                  </Label>
                  <p className="mt-1 text-sp-12 text-sp-muted">
                    {screenshot
                      ? 'Shows the window as it is, with any keys and tokens on screen. It is copied to your clipboard, for you to paste into GitHub.'
                      : captureError || 'No screenshot was captured.'}
                  </p>
                </div>
                <Checkbox
                  id="include-screenshot"
                  checked={includeScreenshot}
                  onCheckedChange={(checked) => setIncludeScreenshot(checked === true)}
                  disabled={!screenshot}
                />
              </div>
              {screenshot && (
                <img
                  src={screenshot.imageDataUrl}
                  alt="Captured bug report screenshot"
                  className="max-h-80 w-full rounded-sp-btn object-contain bg-black"
                />
              )}
            </div>

            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <Label htmlFor="include-diagnostics" className="text-sp-13 text-sp-text">
                    Include redacted diagnostics
                  </Label>
                  {!diagnostics && (
                    <p className="mt-1 text-sp-12 text-sp-muted">
                      {diagnosticsError || 'Diagnostics were unavailable.'}
                    </p>
                  )}
                </div>
                <Checkbox
                  id="include-diagnostics"
                  checked={includeDiagnostics}
                  onCheckedChange={(checked) => setIncludeDiagnostics(checked === true)}
                  disabled={!diagnostics}
                />
              </div>
              {diagnostics && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs font-medium text-sp-text">
                    Preview diagnostics
                  </summary>
                  <pre className="mt-2 max-h-40 overflow-auto rounded-sp-btn bg-sp-surface-lo p-2.5 whitespace-pre-wrap break-words text-sp-11 leading-relaxed text-sp-muted">
                    {buildBugReportMarkdown({ title: '', description: '', diagnostics })
                      .split('## 🚨 Error Logs')[1]
                      ?.split('## 📝 Additional Context')[0]
                      ?.trim()}
                  </pre>
                </details>
              )}
            </div>
          </div>
          {validationError && (
            <p className="text-sp-12-5 text-danger" role="alert">
              {validationError}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="cta"
            size="cta"
            onClick={() => void handleOpenDraft()}
            loading={submitting}
          >
            Open GitHub draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
