import { toast } from 'sonner';
import { hasCompletedOnboarding } from '@/components/shared/onboardingState';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { secureStorage } from '@/lib/shared/secure-storage';
import { useCollectionStore, waitForCollectionHydration } from '@/store/useCollectionStore';
import { buildSampleCollection } from './sampleCollection';

/** Set once the sample has been offered by itself, so that deleting it is final. */
export const SAMPLE_LOADED_KEY = 'restura-sample-collection-loaded';

/** Add the echo-server sample collection (chosen in the welcome screen or the empty sidebar). */
export function addSampleCollection(): void {
  useCollectionStore.getState().addCollection(buildSampleCollection());
  toast.success('Sample collection added');
}

/**
 * Put the sample collection in the sidebar on the first visit to the web app.
 * Someone who has used the app before, or has a collection, never gets it.
 */
export async function loadSampleOnFirstVisit(): Promise<void> {
  if (!hasCapability('collections.sampleOnFirstVisit') || hasCompletedOnboarding()) return;
  await waitForCollectionHydration();
  if (secureStorage.get(SAMPLE_LOADED_KEY) !== null) return;
  secureStorage.set(SAMPLE_LOADED_KEY, 'true');
  const { collections, addCollection } = useCollectionStore.getState();
  if (collections.length === 0) addCollection(buildSampleCollection());
}
