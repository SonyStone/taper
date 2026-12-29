import type { Sample } from './brush';
import { canonicalJson } from './documentFeatures';
import type { VectorGeometry } from './vectorShapes';

/** What a pen did, packet by packet: where it went, or how long it stayed at rest, in milliseconds. */
export type PenInput = { samples: readonly Sample[] } | { rest: number };

/**
 * `input` as text, a few bytes for each sample: places to a 64th of a pixel, pressure to one in 4,096, and times and angles
 * to an eighth of a millisecond or a degree. {@link readTrace} gives it back as that is.
 */
export function writeTrace(input: readonly PenInput[]): string {
  const samples = input.flatMap((packet) => ('samples' in packet ? packet.samples : []));
  const kept = fields.map(({ key }, index) => index < always || samples.some((sample) => sample[key]));
  const bytes: number[] = [];
  writeNumber(bytes, kept.reduce((flags, own, index) => (own ? flags | (1 << index) : flags), 0));
  const last = fields.map(() => 0);
  for (const packet of input) {
    if ('rest' in packet) {
      writeNumber(bytes, 2 * Math.round(packet.rest * 8) + 1);
      continue;
    }

    writeNumber(bytes, 2 * packet.samples.length);
    for (const sample of packet.samples) {
      fields.forEach(({ key, parts }, index) => {
        if (kept[index]) {
          const value = Math.round((sample[key] ?? 0) * parts);
          const step = value - last[index]!;
          last[index] = value;
          // Steps go both ways: 0, -1, 1, -2, 2 and so on.
          writeNumber(bytes, step < 0 ? -2 * step - 1 : 2 * step);
        }
      });
    }
  }

  let text = '';
  for (let start = 0; start < bytes.length; start += 4096) {
    text += String.fromCharCode(...bytes.slice(start, start + 4096));
  }

  return btoa(text);
}

/** The input that `writeTrace` wrote. Throws for text that it did not write. */
export function readTrace(trace: string): PenInput[] {
  const text = atob(trace);
  let at = 0;
  const readNumber = () => {
    let [value, scale] = [0, 1];
    for (;;) {
      const byte = text.charCodeAt(at++);
      if (Number.isNaN(byte) || scale > 2 ** 49) {
        throw new Error('The trace of a pen is damaged.');
      }

      value += (byte & 127) * scale;
      scale *= 128;
      if (byte < 128) {
        return value;
      }
    }
  };
  const flags = readNumber();
  const kept = fields.map((_, index) => !!(flags & (1 << index)));
  const last = fields.map(() => 0);
  const input: PenInput[] = [];
  while (at < text.length) {
    const head = readNumber();
    if (head % 2) {
      input.push({ rest: (head - 1) / 16 });
      continue;
    }

    input.push({
      samples: Array.from({ length: Math.min(head / 2, text.length) }, () => {
        const sample: Sample = { x: 0, y: 0, pressure: 0, time: 0 };
        fields.forEach(({ key, parts }, index) => {
          if (kept[index]) {
            const step = readNumber();
            last[index]! += step % 2 ? -(step + 1) / 2 : step / 2;
            sample[key] = last[index]! / parts;
          }
        });
        return sample;
      })
    });
  }

  return input;
}

/** What a sample has, and into how many parts one of each is divided. The first few are always there. */
const fields = [
  { key: 'x', parts: 64 }, { key: 'y', parts: 64 }, { key: 'pressure', parts: 4096 }, { key: 'time', parts: 8 },
  { key: 'tiltX', parts: 8 }, { key: 'tiltY', parts: 8 }, { key: 'rotation', parts: 8 }, { key: 'tangentialPressure', parts: 4096 }
] as const satisfies readonly { key: Exclude<keyof Sample, 'pointerType'>; parts: number }[];
const always = 4;

/** Appends a whole number, seven bits to a byte, the lowest first. */
function writeNumber(bytes: number[], value: number) {
  while (value >= 128) {
    bytes.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }

  bytes.push(value);
}

/** Tells whether a line is still the one a trace was made for: a short text that differs for others. */
export function geometryMark(geometry: VectorGeometry): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  const text = canonicalJson(geometry)!;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }

  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
