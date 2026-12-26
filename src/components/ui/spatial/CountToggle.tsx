export interface CountToggleProps {
  /** Button label, e.g. "Headers" or "Options". */
  label: string;
  /** What is set or saved behind the button; shown only when there is something. */
  count: number;
  /** Whether the section this button controls is expanded. */
  expanded: boolean;
  onToggle: () => void;
}

/**
 * Compact disclosure button of a streaming client: shows or hides a section and
 * says how much is in it, "Options (2)". Nothing set reads plain "Options".
 */
export function CountToggle({ label, count, expanded, onToggle }: CountToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="h-7 shrink-0 rounded-sp-btn px-2 text-sp-12 text-sp-muted transition-colors hover:bg-sp-hover hover:text-sp-text focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent aria-expanded:bg-sp-active aria-expanded:text-sp-text"
    >
      {label}
      {count > 0 && (
        <>
          {' '}
          <span className="tabular-nums">({count})</span>
        </>
      )}
    </button>
  );
}

export default CountToggle;
