/** One letter: how far it moves the next one, in ems, and its contours as `TextGeometry` keeps them. */
export type Glyph = {
  advance: number;
  outline: number[][];
};

/** A font face. Lengths are in ems, up and down from the baseline as positive numbers. */
export type Face = {
  /** How far lines of it reach over and under the baseline. */
  ascent: number;
  descent: number;
  /** Height of a letter such as x. */
  xHeight: number;
  /** How far the middle of an underline lies under the baseline, and how thick it is. */
  underline: number;
  thickness: number;
  /** The glyph of a code point, read when it is first asked for, or undefined where the font has none. */
  glyph: (code: number) => Glyph | undefined;
};

/** Reads a static TrueType face, whose outlines are in a `glyf` table. Throws for a file without what text needs. */
export function parseTrueType(bytes: Uint8Array): Face {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at);
  const i16 = (at: number) => view.getInt16(at);
  const u32 = (at: number) => view.getUint32(at);
  const tables = new Map<string, number>();
  for (let index = 0; index < u16(4); index++) {
    const at = 12 + 16 * index;
    tables.set(String.fromCharCode(...bytes.subarray(at, at + 4)), u32(at + 8));
  }

  const table = (name: string) => {
    const offset = tables.get(name);
    if (offset === undefined) {
      throw new Error(`This font has no ${name} table.`);
    }

    return offset;
  };
  const [head, hhea, hmtx, loca, glyf, post] = [table('head'), table('hhea'), table('hmtx'), table('loca'), table('glyf'), table('post')];
  const em = u16(head + 18);
  const metricCount = u16(hhea + 34);
  const longOffsets = i16(head + 50) === 1;
  const offsetOf = (id: number) => glyf + (longOffsets ? u32(loca + 4 * id) : 2 * u16(loca + 2 * id));
  const lookup = unicodeMap(view, table('cmap'));
  const glyphs = new Map<number, Glyph>();

  return {
    ascent: i16(hhea + 4) / em,
    descent: -i16(hhea + 6) / em,
    xHeight: i16(table('OS/2') + 86) / em,
    underline: -i16(post + 8) / em,
    thickness: i16(post + 10) / em,
    glyph(code) {
      const known = glyphs.get(code);
      if (known) {
        return known;
      }

      const id = lookup(code);
      if (!id) {
        return undefined;
      }

      const advance = u16(hmtx + 4 * Math.min(id, metricCount - 1)) / em;
      const glyph = { advance, outline: contours(id, 0).map((points) => quadratics(points, em)) };
      glyphs.set(code, glyph);
      return glyph;
    }
  };

  function contours(id: number, depth: number): Vertex[][] {
    const at = offsetOf(id);
    if (at === offsetOf(id + 1)) {
      return [];
    }

    // An accented letter is made of glyphs; one that contains itself would never end.
    if (depth > 32) {
      throw new Error('A glyph of this font contains itself.');
    }

    const count = i16(at);
    return count >= 0 ? simpleContours(view, at + 10, count) : compoundContours(at + 10, depth);
  }

  function compoundContours(start: number, depth: number): Vertex[][] {
    let cursor = start;
    const result: Vertex[][] = [];
    let flags: number;
    do {
      flags = u16(cursor);
      const child = contours(u16(cursor + 2), depth + 1);
      cursor += 4;
      const words = flags & 1;
      const translated = flags & 2;
      const argument = () => {
        if (words) {
          cursor += 2;
          return translated ? i16(cursor - 2) : u16(cursor - 2);
        }

        return translated ? view.getInt8(cursor++) : view.getUint8(cursor++);
      };
      const [a, b] = [argument(), argument()];
      const scale = () => {
        cursor += 2;
        return i16(cursor - 2) / 16384;
      };
      const xx = flags & (8 | 64 | 128) ? scale() : 1;
      const xy = flags & 128 ? scale() : 0;
      const yx = flags & 128 ? scale() : 0;
      const yy = flags & (64 | 128) ? scale() : xx;
      const points = child.flat();
      for (const point of points) {
        const { x, y } = point;
        point.x = xx * x + yx * y;
        point.y = xy * x + yy * y;
      }

      let [dx, dy] = [a, b];
      if (!translated) {
        const [parent, own] = [result.flat()[a], points[b]];
        if (!parent || !own) {
          throw new Error('A glyph of this font hangs on a point it does not have.');
        }

        [dx, dy] = [parent.x - own.x, parent.y - own.y];
      } else if (flags & 2048) {
        [dx, dy] = [xx * a + yx * b, xy * a + yy * b];
      }

      for (const point of points) {
        point.x += dx;
        point.y += dy;
      }

      result.push(...child);
    } while (flags & 32);

    return result;
  }
}

/** Finds the glyph of a code point, 0 for none: in the map of all of Unicode, or else in that of its first 65536. */
function unicodeMap(view: DataView, base: number) {
  const u16 = (at: number) => view.getUint16(at);
  const u32 = (at: number) => view.getUint32(at);
  let short = 0;
  let full = 0;
  for (let index = 0; index < u16(base + 2); index++) {
    const record = base + 4 + 8 * index;
    const [platform, encoding] = [u16(record), u16(record + 2)];
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) {
      continue;
    }

    const at = base + u32(record + 4);
    if (u16(at) === 12) {
      full = at;
    } else if (u16(at) === 4) {
      short = at;
    }
  }

  return (code: number) => {
    if (full) {
      let low = 0;
      let high = u32(full + 12);
      while (low < high) {
        const middle = (low + high) >>> 1;
        const at = full + 16 + middle * 12;
        if (code < u32(at)) {
          high = middle;
        } else if (code > u32(at + 4)) {
          low = middle + 1;
        } else {
          return u32(at + 8) + code - u32(at);
        }
      }
    }

    if (!short || code > 65535) {
      return 0;
    }

    const stride = u16(short + 6);
    for (let index = 0; index < stride; index += 2) {
      const end = short + 14 + index;
      if (code > u16(end)) {
        continue;
      }

      const start = u16(end + stride + 2);
      if (code < start) {
        return 0;
      }

      const delta = u16(end + 2 * stride + 2);
      const range = end + 3 * stride + 2;
      const distance = u16(range);
      if (!distance) {
        return (code + delta) & 65535;
      }

      const glyph = u16(range + distance + 2 * (code - start));
      return glyph ? (glyph + delta) & 65535 : 0;
    }

    return 0;
  };
}

type Point = { x: number; y: number };
/** A point of a contour, on it or pulling it. */
type Vertex = Point & { on: boolean };

function simpleContours(view: DataView, start: number, count: number): Vertex[][] {
  if (!count) {
    return [];
  }

  let cursor = start;
  const ends = Array.from({ length: count }, (_, index) => view.getUint16(cursor + 2 * index));
  cursor += count * 2;
  cursor += 2 + view.getUint16(cursor);
  const flags: number[] = [];
  while (flags.length <= ends.at(-1)!) {
    const flag = view.getUint8(cursor++);
    const copies = flag & 8 ? view.getUint8(cursor++) + 1 : 1;
    for (let index = 0; index < copies; index++) {
      flags.push(flag);
    }
  }

  const coordinates = (short: number, same: number) => {
    let value = 0;
    return flags.map((flag) => {
      if (flag & short) {
        value += (flag & same ? 1 : -1) * view.getUint8(cursor++);
      } else if (!(flag & same)) {
        value += view.getInt16(cursor);
        cursor += 2;
      }

      return value;
    });
  };
  const xs = coordinates(2, 16);
  const ys = coordinates(4, 32);
  const points = flags.map((flag, index) => ({ x: xs[index]!, y: ys[index]!, on: Boolean(flag & 1) }));
  return ends.map((end, index) => points.slice(index ? ends[index - 1]! + 1 : 0, end + 1));
}

/** A contour as `[x, y, cx, cy, x, y, …]` in ems, y down. Between two pulling points one on the contour is implied. */
function quadratics(vertices: Vertex[], em: number): number[] {
  const points = vertices.map(({ x, y, on }) => ({ x: x / em, y: -y / em, on }));
  const [first, last] = [points[0]!, points.at(-1)!];
  const origin: Point = first.on ? first : last.on ? last : midpoint(last, first);
  const values = [origin.x, origin.y];
  let start = origin;
  let control: Point | undefined;
  for (const point of [...points.slice(first.on ? 1 : 0), { ...origin, on: true }]) {
    if (point.on || control) {
      const end = point.on ? point : midpoint(control!, point);
      if (control || start.x !== end.x || start.y !== end.y) {
        const pull = control ?? midpoint(start, end);
        values.push(pull.x, pull.y, end.x, end.y);
      }

      start = end;
    }

    control = point.on ? undefined : point;
  }

  return values.map(inEms);
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** `value` without digits nobody could see, which the drawing would have to store. */
export function inEms(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}
