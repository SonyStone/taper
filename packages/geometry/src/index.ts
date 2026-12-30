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
  pending ??= load().then(({ module, instance }) => createGeometry(module, instance)).catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export type Geometry = ReturnType<typeof createGeometry>;

/**
 * Loads the module anew for one picture, `width` by `height` pixels of `pixels`, whose colors are already times their
 * alpha. It takes some hundred bytes of memory for every pixel until nothing refers to it any more. Its functions take from a
 * tenth of a second to many, so they are for a worker.
 */
export async function loadTracer(pixels: Uint8Array, width: number, height: number) {
  const { instance } = await load();
  const wasm = instance.exports as Exports;
  const room = Math.ceil((width * height) / 2);
  const at = wasm.reserve(room) >>> 0;
  new Uint8Array(wasm.memory.buffer, at, width * height * 4).set(pixels.subarray(0, width * height * 4));
  const darkness = wasm.picture(at, width, height);
  wasm.release(at, room);
  return {
    /** How dark ink has to be to be told from paper in this picture, for `lines`. */
    darkness,
    /**
     * The picture as areas of one color each, bottom to top, the larger ones below: about twice as many for every 25.5 of
     * `detail`, and no more than there are. Each reaches a pixel under those that cover it, so that nothing shows between
     * them. What is not painted stays free.
     */
    areas: (detail: number): TracedShape[] => shapesOf(taken(wasm, wasm.traced(false, detail))),
    /**
     * The picture as the lines of a drawing: what is darker than `darkness`, from 1 to 255, on white paper, along its
     * middle and as wide as it is there.
     */
    lines: (darkness: number): TracedShape[] => shapesOf(taken(wasm, wasm.traced(true, darkness)))
  };
}

export type Tracer = Awaited<ReturnType<typeof loadTracer>>;

/** A shape of a picture: an area to fill by the nonzero rule, or with `width` a line. */
export type TracedShape = {
  /** `#rrggbb` */
  color: string;
  /** From 0 to 1. */
  opacity: number;
  width?: number;
  lines: (Contour & {
    closed: boolean;
    /** Where the line is not as wide as `width`: the number of a curve and how far along it, and the share of it there. */
    widths: { at: number; share: number }[];
  })[];
};

let pending: Promise<Geometry> | undefined;

function shapesOf(found: Float64Array): TracedShape[] {
  let at = 1;
  const next = () => found[at++]!;
  const list = <T>(count: number, one: () => T): T[] => Array.from({ length: count }, one);
  const point = (): Point => ({ x: next(), y: next() });
  return list(next(), () => {
    const color = `#${list(3, next).map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
    const [opacity, width] = [next(), next()];
    return {
      color, opacity, ...(width && { width }),
      lines: list(next(), () => {
        const closed = next() === 1;
        const curves = next();
        return {
          closed, start: point(), curves: list(curves, (): [Point, Point, Point] => [point(), point(), point()]),
          widths: list(next(), () => ({ at: next(), share: next() }))
        };
      })
    };
  });
}

/** The list of numbers at `result`, whose place in the memory is given back. */
function taken(wasm: Exports, result: number): Float64Array {
  const place = result >>> 0;
  const length = new Float64Array(wasm.memory.buffer, place, 1)[0]!;
  const found = new Float64Array(wasm.memory.buffer, place, length).slice();
  wasm.release(place, length);
  return found;
}

function createGeometry(module: WebAssembly.Module, instance: WebAssembly.Instance) {
  let wasm = instance.exports as Exports;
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

      return linesOf(call(numbers, ({ combined }, at, count) => combined(at, count)));
    },
    /**
     * The outline of all that lies within `distance` of `areas`, contours to fill by the nonzero rule, or of `lines`, which
     * stay open. For less than nothing it is that of what of `areas` lies farther than that from their edge, and `lines`
     * do not count. Corners get arcs around them, or stay `pointed` as far as four times the distance. Curves are no more
     * than about `tolerance` off, and what lies closer together than that may be one. The result is as that of `combine`.
     */
    offset({ areas = [], lines = [], ...how }: Offset & { areas?: readonly Contour[]; lines?: readonly Contour[] }): Combined[] {
      return offset(areas, lines, how, false);
    },
    /**
     * The lines that run at `distance` beside the open `line`, to its left where y points down or for less than nothing to
     * its right, and the way it runs. There are several where it comes so close to itself that there is no room, or none.
     */
    beside: (line: Contour, how: Offset): Combined[] => offset([], [line], how, true),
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
      const found = call(numbers, ({ thinned }, at, count) => thinned(at, count));
      return Array.from({ length: (found.length - 1) / 7 }, (_, place) => {
        const [index, soft, kind, ax, ay, bx, by] = found.subarray(1 + place * 7) as unknown as [number, number, number, number, number, number, number];
        return { index, soft: soft === 1, leads: kind === 2 ? [{ x: ax, y: ay }, { x: bx, y: by }] : kind === 1 ? 'straight' : 'same' };
      });
    }
  };

  function offset(areas: readonly Contour[], lines: readonly Contour[], { distance, tolerance, pointed = false }: Offset, oneSided: boolean) {
    const numbers = [distance, tolerance, pointed ? 1 : 0, oneSided ? 1 : 0];
    for (const contours of [areas, lines]) {
      const own = contours.filter(({ curves }) => curves.length);
      numbers.push(own.length);
      own.forEach((contour) => pushLine(numbers, contour));
    }

    return linesOf(call(numbers, ({ offset }, at, count) => offset(at, count)));
  }

  /** The lines in a list from the module. */
  function linesOf(found: Float64Array): Combined[] {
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
  }

  function pushLine(numbers: number[], { start, curves }: Contour) {
    numbers.push(curves.length, start.x, start.y);
    for (const points of curves) {
      for (const { x, y } of points) {
        numbers.push(x, y);
      }
    }
  }

  function crossed(curves: readonly Curve[], first: boolean): Crossing[] {
    const found = call(curves.flatMap((points) => points.flatMap(({ x, y }) => [x, y])), ({ crossed }, at, count) => crossed(at, count, first));
    return Array.from({ length: (found.length - 1) / 4 }, (_, index) => {
      const [one, at, other, there] = found.subarray(1 + index * 4) as unknown as [number, number, number, number];
      return { one, at, other, there };
    });
  }

  /** Hands `numbers` over to `run` and takes the list it returns, which starts with its length. */
  function call(numbers: readonly number[], run: (wasm: Exports, at: number, count: number) => number): Float64Array {
    if (!numbers.every(Number.isFinite)) {
      throw new Error('An outline has a point that is not a finite number.');
    }

    let failure: unknown;
    for (let quarters = 0; quarters < 4; quarters++) {
      try {
        // Places beyond two gigabytes come out as negative numbers.
        const at = wasm.reserve(numbers.length) >>> 0;
        new Float64Array(wasm.memory.buffer, at, numbers.length).set(numbers);
        const found = taken(wasm, run(wasm, at, numbers.length));
        wasm.release(at, numbers.length);
        wasm.turn(0);
        return found;
      } catch (cause) {
        // A call that broke off leaves the memory in disorder, and who asks for the module next gets it anew. linesweeper
        // breaks off at rare outlines, seen from one side.
        failure = cause;
        pending = undefined;
        wasm = new WebAssembly.Instance(module).exports as Exports;
        wasm.turn(quarters + 1);
      }
    }

    wasm.turn(0);
    throw new Error('The outlines could not be worked with.', { cause: failure });
  }
}

/** How far to move an outline, how far it may be off then, and whether its corners stay pointed. */
export type Offset = { distance: number; tolerance: number; pointed?: boolean };

/** A line of a result, which is the caller's own. */
type Combined = { start: Point; curves: [Point, Point, Point][] };

/** What `rust/src/lib.rs` exports. A list of numbers is where it starts in `memory` and how many it has. */
type Exports = {
  memory: WebAssembly.Memory;
  reserve(count: number): number;
  release(at: number, count: number): void;
  turn(quarters: number): void;
  combined(at: number, count: number): number;
  crossed(at: number, count: number, first: boolean): number;
  offset(at: number, count: number): number;
  thinned(at: number, count: number): number;
  picture(at: number, width: number, height: number): number;
  traced(lines: boolean, value: number): number;
};

async function load(): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  const node = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;
  return WebAssembly.instantiate(await (node ? fileBytes() : fetchedBytes()));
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
