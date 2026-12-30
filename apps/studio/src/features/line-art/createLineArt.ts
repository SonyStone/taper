import type { LineArt } from '@taperpaint/core/vectorArt';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createSignal } from 'solid-js';
import { artOf } from './artOf';
import { createArtStorage, type ArtStorage } from './artStorage';
import { givenArt } from './givenArt';

/** A drawing for lines that can be chosen, by its name, which no other one has. */
export type NamedArt = LineArt & { name: string };

/**
 * The drawings that lines can be made of: a few that come with the app, and those made of shapes on this device, which are
 * remembered on it. A line keeps its own, so taking one off the list changes no drawing. Must be created within a Solid
 * owner.
 */
export function createLineArt(options: {
  /** The shapes that a new one would be made of, bottom to top. */
  chosen: () => readonly VectorShape[];
  /** Has the selected lines, or the next one, made of `art`. */
  use: (art: LineArt | null) => unknown;
  storage?: ArtStorage;
}) {
  const storage = options.storage ?? createArtStorage();
  const [own, setOwn] = createSignal<readonly NamedArt[]>([]);
  /** The same between a change and Solid's next flush. */
  let latest: readonly NamedArt[] = [];
  const read = storage.read().then((stored) => {
    keep([...stored.filter((art): art is NamedArt => art.name !== undefined), ...latest]);
  });
  // Without them there are still those that come with the app; making or removing one says what is wrong.
  read.catch(() => {});

  return {
    /** All there are, the latest one made first. */
    choices: (): readonly NamedArt[] => [...own().toReversed(), ...givenArt],
    find: (name: string): LineArt | undefined => [...own(), ...givenArt].find((art) => art.name === name),
    /** Whether `name` is one made here, which can be taken off the list. */
    isOwn: (name: string) => own().some((art) => art.name === name),
    /** Whether there are shapes to make one of. */
    canMake: () => options.chosen().some(({ stroke, fill, geometry }) => !stroke?.brush && (fill || stroke || geometry.kind === 'text')),
    /** Makes one of the selected shapes, which stay as they are, and has the next line made of it. */
    async make(): Promise<NamedArt> {
      const shapes = options.chosen();
      await read;
      const names = new Set([...latest, ...givenArt].map(({ name }) => name));
      let number = 1;
      while (names.has(`Drawing ${number}`)) {
        number++;
      }

      const name = `Drawing ${number}`;
      const art = { ...await artOf(shapes, name), name };
      // What has one color only is most often meant to have that of the line.
      const made: NamedArt = new Set(art.parts.map(({ color }) => color)).size === 1 ? { ...art, tinted: true } : art;
      await storage.write(keep([...latest, made]));
      return made;
    },
    async remove(name: string) {
      await read;
      await storage.write(keep(latest.filter((art) => art.name !== name)));
    },
    use: (art: LineArt | null) => options.use(art)
  };

  function keep(next: readonly NamedArt[]) {
    latest = next;
    setOwn(next);
    return next;
  }
}

export type LineArtLibrary = ReturnType<typeof createLineArt>;
