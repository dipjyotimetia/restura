import { lazyComponent } from '@/lib/shared/lazyComponent';

/**
 * The save-to-collection dialog, loaded on first open. Both mount sites (the
 * workspace and the tab strip's standalone fallback) render it only while a
 * save is in progress, so it stays out of the entry bundle.
 */
export const SaveToCollectionDialog = lazyComponent(async () => {
  const module = await import('./SaveToCollectionDialog');
  return { default: module.SaveToCollectionDialog };
});
