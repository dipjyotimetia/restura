/** Top-level links shown in the header of every docs page and the roadmap.
 * `match` lists the path prefixes that mark a link as the current section. */
export const siteNav = [
  { label: 'Get started', href: '/overview/quick-start/', match: ['/overview/'] },
  { label: 'Protocols', href: '/protocols/http/', match: ['/protocols/'] },
  { label: 'Guides', href: '/guides/collections/', match: ['/guides/', '/self-hosting/'] },
  { label: 'Reference', href: '/reference/capability-matrix/', match: ['/reference/'] },
  { label: 'Roadmap', href: '/roadmap/', match: ['/roadmap/'] },
] as const;

/** The link for the section `pathname` belongs to, if any. Roadmap pages under
 * /overview/ (the delivery plan) count as Roadmap, not Get started. */
export function currentSection(pathname: string): string | undefined {
  if (pathname.startsWith('/overview/delivery-plan')) return 'Roadmap';
  return siteNav.find((link) => link.match.some((prefix) => pathname.startsWith(prefix)))?.label;
}
