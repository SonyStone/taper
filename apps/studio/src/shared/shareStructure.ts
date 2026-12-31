/**
 * `after` with everything in it that is as it was in `before` taken from there, down to `before` itself where nothing
 * changed, so that what reads a part of it by identity runs only for what did change. For plain data without cycles: objects,
 * arrays and maps; anything else is compared as a value. Neither is written to.
 */
export function shareStructure<T>(before: unknown, after: T): T {
  if (Object.is(before, after)) {
    return after;
  }

  if (after instanceof Map && before instanceof Map) {
    let same = before.size === after.size;
    let shared: Map<unknown, unknown> | undefined;

    for (const [key, value] of after) {
      const kept = shareStructure(before.get(key), value);
      same &&= before.has(key) && Object.is(kept, before.get(key));

      if (!Object.is(kept, value)) {
        shared ??= new Map(after);
        shared.set(key, kept);
      }
    }

    return (same ? before : (shared ?? after)) as T;
  }

  if (!isPlain(before) || !isPlain(after) || Array.isArray(before) !== Array.isArray(after)) {
    return after;
  }

  const keys = Reflect.ownKeys(after);
  let same = Reflect.ownKeys(before).length === keys.length;
  let shared: Record<PropertyKey, unknown> | undefined;

  for (const key of keys) {
    const kept = shareStructure(before[key], after[key]);
    same &&= key in before && Object.is(kept, before[key]);

    if (!Object.is(kept, after[key])) {
      shared ??= (Array.isArray(after) ? [...after] : { ...after }) as Record<PropertyKey, unknown>;
      shared[key] = kept;
    }
  }

  return (same ? before : (shared ?? after)) as T;
}

function isPlain(value: unknown): value is Record<PropertyKey, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}
