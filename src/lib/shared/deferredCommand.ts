/**
 * A command given on a screen that cannot run it (File > New Request in the AI
 * Lab): it waits here until the screen that can has mounted.
 */
const waiting = new Set<string>();

export function deferCommand(command: string): void {
  waiting.add(command);
}

/** Whether `command` was waiting; asking takes it. */
export function takeDeferredCommand(command: string): boolean {
  return waiting.delete(command);
}
