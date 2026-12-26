import type { PostmanExportReport } from '@shared/collections/postman';
import { toast } from 'sonner';
import { plural } from '@/lib/shared/plural';

const MAX_LISTED = 8;

/** The export report as a short list (names + fixed notes only — never values). */
export function PostmanExportReportList({ report }: { report: PostmanExportReport }) {
  const shown = report.entries.slice(0, MAX_LISTED);
  const more = report.entries.length - shown.length;
  return (
    <ul
      className="space-y-1 text-sp-12 max-h-40 overflow-y-auto pr-1"
      data-testid="postman-export-report"
    >
      {shown.map((entry, index) => (
        <li key={index}>
          {entry.detail} (&quot;{entry.itemName}&quot;)
        </li>
      ))}
      {more > 0 && <li>and {more} more</li>}
    </ul>
  );
}

/**
 * Tell the user what a Postman v3 or v2.1 export left out (SSE / non-HTTP requests, WSSE auth,
 * emptied secrets, Restura-only settings, …). Mirrors the import banner's
 * warning list, as a toast because export has no dialog of its own.
 */
export function showPostmanExportReport(report: PostmanExportReport, success: string): void {
  if (report.entries.length === 0) {
    toast.success(success);
    return;
  }
  toast.warning(`${success}. ${plural(report.entries.length, 'item')} changed or left out`, {
    description: <PostmanExportReportList report={report} />,
    duration: 15_000,
  });
}
