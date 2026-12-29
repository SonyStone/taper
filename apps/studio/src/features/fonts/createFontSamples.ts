import { onCleanup } from 'solid-js';
import type { Fonts } from './createFonts';
import { sampleUrl, type CatalogueEntry } from './fontCatalogue';

/**
 * Lets the page show names in their own fonts. `familyOf` resolves the CSS family to set `name` in, given its `entry`
 * for a font of the catalogue that is not here yet, or undefined where the name has to do without. Must be created
 * within a Solid owner, which takes the fonts away from the page again.
 */
export function createFontSamples(fonts: Pick<Fonts, 'sample'>) {
  const families = new Map<string, Promise<string | undefined>>();
  const loaded: FontFace[] = [];
  onCleanup(() => loaded.forEach((face) => document.fonts.delete(face)));

  return {
    familyOf(name: string, entry?: CatalogueEntry): Promise<string | undefined> {
      const key = entry ? entry.id : `${name}/here`;
      let family = families.get(key);
      if (!family) {
        family = load(name, entry).catch(() => undefined);
        families.set(key, family);
        // A sample that could not be downloaded may come the next time its row shows.
        void family.then((loaded) => loaded === undefined && families.delete(key));
      }

      return family;
    }
  };

  async function load(name: string, entry: CatalogueEntry | undefined): Promise<string | undefined> {
    const source = entry ? sampleUrl(entry) : await fonts.sample(name);
    if (!source) {
      return undefined;
    }

    const family = `sample ${loaded.length} ${name.replace(/["\\]/g, '')}`;
    const face = new FontFace(family, typeof source === 'string' ? `url(${JSON.stringify(source)})` : source);
    loaded.push(face);
    document.fonts.add(await face.load());
    return `"${family}"`;
  }
}
