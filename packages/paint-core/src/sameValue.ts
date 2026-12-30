/**
 * Whether two values of a document say the same: primitives, arrays, plain objects and bytes. A property that is
 * undefined counts as absent, as it does in a saved drawing. The values are immutable and an edit keeps what it does
 * not change, so an object is equal to itself without a look inside: comparing two versions of a drawing costs as much
 * as what differs between them.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }

  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) {
    return false;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && sameItems(a, b);
  }

  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    return a instanceof Uint8Array && b instanceof Uint8Array && sameItems(a, b);
  }

  return hasAll(a, b) && hasAll(b, a, false);
}

function sameItems(a: ArrayLike<unknown>, b: ArrayLike<unknown>) {
  if (a.length !== b.length) {
    return false;
  }

  for (let index = 0; index < a.length; index++) {
    if (!sameValue(a[index], b[index])) {
      return false;
    }
  }

  return true;
}

/** Whether `other` has every property of `value`, with the same value unless `compared` is false. */
function hasAll(value: object, other: object, compared = true) {
  return Object.entries(value).every(([key, item]) => {
    const own = (other as Record<string, unknown>)[key];
    return item === undefined || (compared ? sameValue(item, own) : own !== undefined);
  });
}
