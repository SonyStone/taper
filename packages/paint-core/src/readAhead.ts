/**
 * Reads `items` with `read` before they are asked for, a bounded number of them at a time, in that order. Returns what
 * gives the result for one of them once, or reads any other when asked. A failed read fails where its result is asked for.
 */
export function readAhead<Item, Result>(items: readonly Item[], read: (item: Item) => Promise<Result>, atOnce = 16) {
  const reading = new Map<Item, Promise<Result>>();
  let next = 0;
  const go = () => {
    while (next < items.length && reading.size < atOnce) {
      const item = items[next++]!;
      if (!reading.has(item)) {
        const result = read(item);
        // Whoever asks for it hears of a failure; a frame that ends before that has no use for it.
        result.catch(() => {});
        reading.set(item, result);
      }
    }
  };
  go();
  return async (item: Item): Promise<Result> => {
    try {
      return await (reading.get(item) ?? read(item));
    } finally {
      reading.delete(item);
      go();
    }
  };
}
