import { type CapabilityName, isCapableHere } from './capabilities';
import { isElectron } from './platform';

/**
 * Whether the Target this renderer runs on supports `name`, as declared in the
 * capability registry (`capabilities.ts`, ADR 0012).
 *
 * Feature code asks this ("can this platform do X?") instead of calling
 * `isElectron`, so the answer, the "Desktop only" badges and the generated
 * capability matrix come from the same row. `isElectron` is for transport
 * selection and preload-bridge plumbing (ADR 0017); its use in `src/` is
 * capped by an architecture ratchet that may only go down.
 *
 * Kept out of `capabilities.ts` because that module is bundled by the matrix
 * generator and must stay free of renderer/DOM imports.
 */
export function hasCapability(name: CapabilityName): boolean {
  return isCapableHere(name, isElectron());
}
