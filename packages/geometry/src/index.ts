export type Point = { x: number; y: number };
/** A cubic Bézier curve: its start, the two points that pull it, and its end. A straight one has the two on its ends. */
export type Curve = readonly [start: Point, out: Point, into: Point, end: Point];
/** A closed line: where it starts, then its curves, each as two control points and an end. */
export type Contour = { readonly start: Point; readonly curves: readonly (readonly [Point, Point, Point])[] };
/** Where two curves meet: their indices, and how far along each, from 0 to 1. A curve that crosses itself is both. */
export type Crossing = { one: number; at: number; other: number; there: number };

/** A point of a line that stays, by its index, and what leads on from it: what did, a straight line, or a curve with these control points. */
export type Stay = { index: number; /** The line has no corner here. */ soft: boolean; leads: 'same' | 'straight' | [out: Point, into: Point] };

/** All of the areas, the first without the others, what all share, or what an odd number of them covers. */
export type Combination = (typeof combinations)[number];
const combinations = ['unite', 'subtract', 'intersect', 'exclude'] as const;

/**
 * Loads the module once; calls share it, and a failed attempt can be retried. Browsers fetch the `.wasm` file beside this
 * one, Node reads it from disk. Its functions run at once and throw for a point that is not a finite number.
 */
export function loadGeometry(): Promise<Geometry> {
  pending ??= load().catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export type Geometry = ReturnType<typeof createGeometry>;

let pending: Promise<Geometry> | undefined;

function createGeometry(wasm: Exports) {
  return {
    /**
     * The outline of `areas` combined, for a fill by the nonzero rule: holes run the other way round. Each area is closed
     * lines, open ones as if closed, that hold what they go round at all or, for `evenodd`, an odd number of times.
     *
     * Every curve is one of `areas` or a part of one, within a ten-millionth of the size of all of them. It ends where
     * a curve of theirs does, or where the outline goes on along another one; straight ones that go on in one line are
     * one. What is thinner than that is left out, and nothing left is an empty list. A contour has two curves at least.
     * Among thousands of curves that run close to each other, some may be a hundred-thousandth off.
     */
    combine(areas: readonly (readonly Contour[])[], how: Combination, rule: 'nonzero' | 'evenodd' = 'nonzero'): Combined[] {
      const numbers = [combinations.indexOf(how), rule === 'evenodd' ? 1 : 0, areas.length];
      for (const contours of areas) {
        numbers.push(contours.length);
        contours.forEach((contour) => pushLine(numbers, contour));
      }

      const found = call(numbers, wasm.combined);
      let at = 1;
      const count = found[at++]!;
      if (count < 0) {
        throw new Error('The outlines could not be combined.');
      }

      const point = (): Point => ({ x: found[at++]!, y: found[at++]! });
      return Array.from({ length: count }, () => {
        const curves = found[at++]!;
        return { start: point(), curves: Array.from({ length: curves }, (): [Point, Point, Point] => [point(), point(), point()]) };
      });
    },
    /**
     * Where `curves` cross or touch each other and cross themselves, `one` never after `other`. Curves that lie on each
     * other meet where that begins and ends, and those that follow each other where they join. A curve does not meet itself
     * at its own two ends.
     */
    crossings: (curves: readonly Curve[]): Crossing[] => crossed(curves, false),
    /** Where `curve` crosses each of `others`, `one` being 0 for it and `other` an index of them. */
    crossingsWith: (curve: Curve, others: readonly Curve[]): Crossing[] =>
      crossed([curve, ...others], true).map((crossing) => ({ ...crossing, other: crossing.other - 1 })),
    /**
     * The points of `line` that stay, two at least, when it may go up to `tolerance` beside where it went: as few as are
     * found, each in its place. `fixed` says of every point whether it has to stay. So do the ends of an open line and
     * every bend of more than 30°. The line of a `closed` one ends where it starts, and that point counts once.
     */
    thin(line: Contour, closed: boolean, fixed: readonly boolean[], tolerance: number): Stay[] {
      const numbers = [closed ? 1 : 0, tolerance, fixed.length, ...fixed.map(Number)];
      pushLine(numbers, line);
      const found = call(numbers, wasm.thinned);
      return Array.from({ length: (found.length - 1) / 7 }, (_, place) => {
        const [index, soft, kind, ax, ay, bx, by] = found.subarray(1 + place * 7) as unknown as [number, number, number, number, number, number, number];
        return { index, soft: soft === 1, leads: kind === 2 ? [{ x: ax, y: ay }, { x: bx, y: by }] : kind === 1 ? 'straight' : 'same' };
      });
    }
  };

  function pushLine(numbers: number[], { start, curves }: Contour) {
    numbers.push(curves.length, start.x, start.y);
    for (const points of curves) {
      for (const { x, y } of points) {
        numbers.push(x, y);
      }
    }
  }

  function crossed(curves: readonly Curve[], first: boolean): Crossing[] {
    const found = call(curves.flatMap((points) => points.flatMap(({ x, y }) => [x, y])), (at, count) => wasm.crossed(at, count, first));
    return Array.from({ length: (found.length - 1) / 4 }, (_, index) => {
      const [one, at, other, there] = found.subarray(1 + index * 4) as unknown as [number, number, number, number];
      return { one, at, other, there };
    });
  }

  /** Hands `numbers` over to `run` and takes the list it returns, which starts with its length. */
  function call(numbers: readonly number[], run: (at: number, count: number) => number): Float64Array {
    if (!numbers.every(Number.isFinite)) {
      throw new Error('An outline has a point that is not a finite number.');
    }

    try {
      const at = wasm.reserve(numbers.length);
      new Float64Array(wasm.memory.buffer, at, numbers.length).set(numbers);
      const result = run(at, numbers.length);
      const length = new Float64Array(wasm.memory.buffer, result, 1)[0]!;
      const found = new Float64Array(wasm.memory.buffer, result, length).slice();
      wasm.release(result, length);
      wasm.release(at, numbers.length);
      return found;
    } catch (cause) {
      // A call that broke off leaves the memory in disorder, so the module is loaded anew for the next one.
      pending = undefined;
      throw new Error('The outlines could not be worked with.', { cause });
    }
  }
}

/** A contour of a result, which is the caller's own. */
type Combined = { start: Point; curves: [Point, Point, Point][] };

/** What `rust/src/lib.rs` exports. A list of numbers is where it starts in `memory` and how many it has. */
type Exports = {
  memory: WebAssembly.Memory;
  reserve(count: number): number;
  release(at: number, count: number): void;
  combined(at: number, count: number): number;
  crossed(at: number, count: number, first: boolean): number;
  thinned(at: number, count: number): number;
};

async function load(): Promise<Geometry> {
  const node = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;
  const { instance } = await WebAssembly.instantiate(await (node ? fileBytes() : fetchedBytes()));
  return createGeometry(instance.exports as Exports);
}

async function fetchedBytes(): Promise<ArrayBuffer> {
  const response = await fetch(new URL('../wasm/geometry.wasm', import.meta.url));
  if (!response.ok) {
    throw new Error(`The geometry module could not be loaded: ${response.status}.`);
  }

  return response.arrayBuffer();
}

/** Under Node, which cannot fetch `file:` URLs, the bytes of the module. */
async function fileBytes(): Promise<Uint8Array<ArrayBuffer>> {
  // Computed specifiers keep bundlers from emitting the file twice or resolving a Node module for the browser.
  const path = '../wasm/geometry.wasm';
  const fs = 'node:fs/promises';
  const { readFile } = (await import(/* @vite-ignore */ fs)) as { readFile: (url: URL) => Promise<Uint8Array<ArrayBuffer>> };
  return readFile(new URL(path, import.meta.url));
}
