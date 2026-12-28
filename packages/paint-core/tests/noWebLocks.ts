// Node 24 brought Web Locks, which outlive a test and make the next one wait for the same drawing. Tests of the storage
// lock bring locks of their own; to the others Node is a runtime without them, whatever its version.
if (globalThis.navigator) {
  Object.defineProperty(globalThis.navigator, 'locks', { value: undefined, configurable: true });
}

export {};
