import type { ReactNode } from 'react';
import type { CookieItem } from '@/features/http/lib/cookieJar';
import {
  type NotSentReason,
  notSentText,
  type RequestCookiePlan,
} from '@/features/http/lib/requestCookies';
import { useActiveTabField } from '@/store/selectors';

interface RequestCookiesViewProps {
  plan: RequestCookiePlan;
  renderRow: (cookie: CookieItem, reason?: string) => ReactNode;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="sp-label px-5 pt-4 pb-1">{title}</h3>
      {children}
    </section>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="px-5 py-2 text-sp-12 text-sp-muted">{children}</p>
);

/** What the open request takes from the jar, and why its site's other cookies stay behind. */
export function RequestCookiesView({ plan, renderRow }: RequestCookiesViewProps) {
  const hasScript = useActiveTabField((tab) => Boolean(tab?.request.preRequestScript?.trim()));
  if (!plan.ok) return <Note>Can’t tell which cookies are sent. {plan.problem}</Note>;
  const { host, jarOff, sent, notSent } = plan;
  const row = ({ cookie, reason }: { cookie: CookieItem; reason: NotSentReason }) =>
    renderRow(cookie, notSentText(cookie, reason));
  return (
    <>
      {jarOff && (
        <Note>
          The cookie jar is off for this request, so no stored cookie is sent and none is kept from
          the response. Turn it back on in the request’s Settings tab or in Settings → Requests.
        </Note>
      )}
      <Section title={`Sent to ${host} (${sent.length})`}>
        {sent.length === 0 ? (
          <Note>No stored cookie goes with this request.</Note>
        ) : (
          <ul>{sent.map((cookie) => renderRow(cookie))}</ul>
        )}
      </Section>
      {notSent.length > 0 && (
        <Section title={`Not sent (${notSent.length})`}>
          <ul>{notSent.map(row)}</ul>
        </Section>
      )}
      {hasScript && <Note>This request’s pre-request script can still change its cookies.</Note>}
    </>
  );
}
