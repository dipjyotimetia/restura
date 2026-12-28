import { toast } from 'sonner';
import { hasCompletedOnboarding } from '@/components/shared/onboardingState';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { waitForHydration } from '@/lib/shared/persistence/waitForHydration';
import { secureStorage } from '@/lib/shared/secure-storage';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import {
  buildSampleCollection,
  buildSampleEnvironment,
  SAMPLE_ENVIRONMENT_NAME,
} from './sampleCollection';

/** Set once the sample has been offered by itself, so that deleting it is final. */
export const SAMPLE_LOADED_KEY = 'restura-sample-collection-loaded';

/**
 * Add the sample and its environment, which becomes the active one unless the
 * user has chosen another. Returns the environment's id when it is not active.
 */
async function addSample(): Promise<string | null> {
  await Promise.all([waitForHydration(useCollectionStore), waitForHydration(useEnvironmentStore)]);
  const collection = buildSampleCollection();
  const environment = buildSampleEnvironment(collection.id);
  useCollectionStore.getState().addCollection(collection);
  const { addEnvironment, activeEnvironmentId, setActiveEnvironment } =
    useEnvironmentStore.getState();
  addEnvironment(environment);
  if (activeEnvironmentId) return environment.id;
  setActiveEnvironment(environment.id);
  return null;
}

/** Add the echo-server sample collection (chosen in the welcome screen or the empty sidebar). */
export async function addSampleCollection(): Promise<void> {
  const inactiveId = await addSample();
  if (!inactiveId) {
    toast.success('Sample collection added');
    return;
  }
  toast.success('Sample collection added', {
    description: `Its HTTP requests need the ${SAMPLE_ENVIRONMENT_NAME} environment.`,
    action: {
      label: 'Switch environment',
      onClick: () => useEnvironmentStore.getState().setActiveEnvironment(inactiveId),
    },
  });
}

/**
 * Put the sample collection in the sidebar on the first visit to the web app.
 * Someone who has finished or skipped the welcome screen, or has a collection, never gets it.
 */
export async function loadSampleOnFirstVisit(): Promise<void> {
  if (!hasCapability('collections.sampleOnFirstVisit') || hasCompletedOnboarding()) return;
  await waitForHydration(useCollectionStore);
  if (secureStorage.get(SAMPLE_LOADED_KEY) !== null) return;
  secureStorage.set(SAMPLE_LOADED_KEY, 'true');
  if (useCollectionStore.getState().collections.length === 0) await addSample();
}
