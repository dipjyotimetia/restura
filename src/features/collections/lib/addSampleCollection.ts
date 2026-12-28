import { toast } from 'sonner';
import { hasCompletedOnboarding } from '@/components/shared/onboardingState';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { secureStorage } from '@/lib/shared/secure-storage';
import { useCollectionStore, waitForCollectionHydration } from '@/store/useCollectionStore';
import { useEnvironmentStore, waitForEnvironmentHydration } from '@/store/useEnvironmentStore';
import { buildSampleCollection, buildSampleEnvironment } from './sampleCollection';

/** Set once the sample has been offered by itself, so that deleting it is final. */
export const SAMPLE_LOADED_KEY = 'restura-sample-collection-loaded';

/** The sample and its environment, which becomes the active one unless the user has chosen another. */
function addSample(): void {
  const collection = buildSampleCollection();
  const environment = buildSampleEnvironment(collection.id);
  useCollectionStore.getState().addCollection(collection);
  const { addEnvironment, activeEnvironmentId, setActiveEnvironment } =
    useEnvironmentStore.getState();
  addEnvironment(environment);
  if (!activeEnvironmentId) setActiveEnvironment(environment.id);
}

/** Add the echo-server sample collection (chosen in the welcome screen or the empty sidebar). */
export function addSampleCollection(): void {
  addSample();
  toast.success('Sample collection added');
}

/**
 * Put the sample collection in the sidebar on the first visit to the web app.
 * Someone who has used the app before, or has a collection, never gets it.
 */
export async function loadSampleOnFirstVisit(): Promise<void> {
  if (!hasCapability('collections.sampleOnFirstVisit') || hasCompletedOnboarding()) return;
  await Promise.all([waitForCollectionHydration(), waitForEnvironmentHydration()]);
  if (secureStorage.get(SAMPLE_LOADED_KEY) !== null) return;
  secureStorage.set(SAMPLE_LOADED_KEY, 'true');
  if (useCollectionStore.getState().collections.length === 0) addSample();
}
