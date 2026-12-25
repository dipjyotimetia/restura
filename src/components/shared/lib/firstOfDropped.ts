import { toast } from 'sonner';

/** The file to import of those dropped together; says so when others are left out. */
export function firstOfDropped(files: FileList | undefined): File | undefined {
  const [first, ...rest] = Array.from(files ?? []);
  if (first && rest.length > 0) {
    toast.info(`Only “${first.name}” is being imported`, {
      description: `Files are imported one at a time. Drop ${
        rest.length === 1 ? 'the other one' : `the other ${rest.length}`
      } after it.`,
    });
  }
  return first;
}
