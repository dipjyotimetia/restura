const lastRun = new Map<string, Promise<unknown>>();

/** Run `task` once every earlier task under `key` has ended; at once when there is none. */
export function runInTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = lastRun.get(key);
  const run = previous ? previous.then(task, task) : task();
  lastRun.set(key, run);
  const forget = () => {
    if (lastRun.get(key) === run) lastRun.delete(key);
  };
  run.then(forget, forget);
  return run;
}
