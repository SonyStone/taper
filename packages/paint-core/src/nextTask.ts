/**
 * Lets the thread get to what waits for it, such as input, and goes on right after. A timer of no time does the same,
 * but browsers hold one that follows others back for 4 ms, as long as the work between two of them takes.
 */
export function nextTask() {
  return new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });
}
