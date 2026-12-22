import { useSettingsStore } from '@/store/useSettingsStore';
import { useMediaQuery } from './useMediaQuery';

/** Below this width the request/response split is forced to stacked. */
export const NARROW_WORKSPACE_QUERY = '(max-width: 999px)';

/**
 * The band where a docked sidebar leaves too little for two panes. Below it the
 * sidebar is an overlay ({@link SIDEBAR_OVERLAY_QUERY}) and takes no width.
 */
export const DOCKED_SIDEBAR_NARROW_QUERY = '(min-width: 1100px) and (max-width: 1199px)';

/** Why the side-by-side layout setting is currently overridden. */
export const NARROW_LAYOUT_REASON = 'Window too narrow for side-by-side';

/**
 * True while the window is too narrow for a side-by-side request/response
 * layout — the workspace then renders stacked regardless of the persisted
 * `layoutOrientation`, so controls that write it should say so.
 */
export function useNarrowWorkspace(): boolean {
  const sidebarDocked = useSettingsStore((s) => s.settings.sidebarCollapsed !== true);
  const narrow = useMediaQuery(NARROW_WORKSPACE_QUERY);
  const narrowWhenDocked = useMediaQuery(DOCKED_SIDEBAR_NARROW_QUERY);
  return narrow || (sidebarDocked && narrowWhenDocked);
}

/** Phones, upright or on their side. The `short` CSS variant is the same height. */
export const PHONE_QUERY = '(max-width: 639px), (max-height: 499px)';

/** True when the request/response split has no room: panes show one at a time. */
export function usePhoneWorkspace(): boolean {
  return useMediaQuery(PHONE_QUERY);
}

/**
 * Below this width the 268px sidebar would take ~30% of the window, so it
 * becomes an overlay: hidden by default and opened over the workspace by the
 * sidebar toggle. The freed width keeps the panes side by side on a tablet on
 * its side; the split only stacks below {@link NARROW_WORKSPACE_QUERY}. The
 * persisted `sidebarCollapsed` is never written.
 */
export const SIDEBAR_OVERLAY_QUERY = '(max-width: 1099px)';

/** True while the sidebar should render as an overlay instead of a column. */
export function useSidebarOverlay(): boolean {
  return useMediaQuery(SIDEBAR_OVERLAY_QUERY);
}
