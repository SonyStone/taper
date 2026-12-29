import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * Serves the fonts that come with the editor from their files, for tests, which have no server to load them from.
 * `answer` gives what else there is on the internet: bytes, or a value to send as JSON; undefined is not found.
 */
export function serveFonts(answer: (url: string) => Uint8Array | object | undefined = () => undefined): typeof fetch {
  return async (input) => {
    const url = String(input);
    const found = /^https?:/.test(url) ? answer(url) : fontFile(basename(url));
    return found === undefined
      ? new Response(undefined, { status: 404 })
      : new Response(found instanceof Uint8Array ? (found as Uint8Array<ArrayBuffer>) : JSON.stringify(found));
  };
}

/** The bytes of a font that comes with the editor, such as `Inter-Regular.ttf`. */
export function fontFile(name: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(readFileSync(join(import.meta.dirname, '../../features/fonts/files', name)));
}

/** An OpenType font with PostScript outlines and one letter, A: a circle of radius 0.4 em around (0.5, 0.4). */
export const circleFont = decoded(
  'T1RUTwAJAIAAAwAQQ0ZGIIpqtGkAAAJUAAAAY09TLzJFIka/AAABAAAAAGBjbWFwAAwAlAAAAgAAAAA0aGVhZDGvoogAAACcAAAANmhoZWEHCgOHAAAA1AAA' +
  'ACRobXR4BdwAZAAAArgAAAAIbWF4cAACUAAAAAD4AAAABm5hbWXPMjg2AAABYAAAAJ9wb3N0/58AMgAAAjQAAAAgAAEAAAABAAAs14o/Xw889QADA+gAAAAA' +
  '51ivRAAAAADnWK9EAGQAAAOEAyAAAAADAAIAAAAAAAAAAQAAAyD/OAAAA+gAZABkA4QAAQAAAAAAAAAAAAAAAAAAAAIAAFAAAAIAAAAEAu4BkAAFAAQAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAA/Pz8/AAAAQQBBAyD/OAAAAyAAyAAAAAAAAAAAAfQAAAAAACAAAAAAAAYATgAB' +
  'AAAAAAABAAYAAAABAAAAAAACAAcABgABAAAAAAAGAA4ADQADAAEECQABAAwAGwADAAEECQACAA4AJwADAAEECQAGABwANUNpcmNsZVJlZ3VsYXJDaXJjbGUt' +
  'UmVndWxhcgBDAGkAcgBjAGwAZQBSAGUAZwB1AGwAYQByAEMAaQByAGMAbABlAC0AUgBlAGcAdQBsAGEAcgAAAAACAAAAAwAAABQAAwABAAAAFAAEACAAAAAE' +
  'AAQAAQAAAEH//wAAAEH////AAAEAAAAAAAMAAAAAAAD/nAAyAAAAAAAAAAAAAAAAAAAAAAAAAAABAAQBAAEBAQ9DaXJjbGUtUmVndWxhcgABAQEP74v6GPm0' +
  'BbkPi+4SvBEAAAAAAAAiAAIBAQQt+IgO+nz6GPgkFfdx+0f3R/tx+3H7R/tH+3H7cfdH+0f3cfdx90f3R/dxHg4AAfQAAAPoAGQ='
);

/** A variable font whose letters A and あ are a bar, from 0.1 em wide at weight 100 to 0.5 em at 900. */
export const stretchFont = decoded(
  'AAEAAAAMAIAAAwBAT1MvMkUidfoAAAFIAAAAYGNtYXBgVNCcAAABsAAAADxmdmFye8VpkgAAAwQAAAAkZ2x5ZvLL2XoAAAH0AAAAGGd2YXLXnyJDAAADKAAA' +
  'ADJoZWFkLiuiJAAAAMwAAAA2aGhlYQOGA4cAAAEEAAAAJGhtdHgETAAAAAABqAAAAAhsb2NhAAwAAAAAAewAAAAGbWF4cAAEAAYAAAEoAAAAIG5hbWVS0g8b' +
  'AAACDAAAAM9wb3N0/8QAMgAAAtwAAAAmAAEAAAABAADvEw9OXw889QADA+gAAAAA51ivRAAAAADnWK9EAAAAAABkArwAAAADAAIAAAAAAAAAAQAAAyD/OAAA' +
  'AlgAAAH0AGQAAQAAAAAAAAAAAAAAAAAAAAIAAQAAAAIABAABAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAEAiYBkAAFAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAEAAgAAAAAAAAAAAAA/Pz8/AAAAQTBCAyD/OAAAAyAAyAAAAAAAAAAAAfQAAAAAACAAAAH0AAACWAAAAAAAAgAAAAMAAAAUAAMAAQAA' +
  'ABQABAAoAAAABgAEAAEAAgBBMEL//wAAAEEwQv///8DPvwABAAAAAAAAAAAAAAAMAAAAAQAAAAAAZAK8AAMAADERMxFkArz9RAAAAAAIAGYAAQAAAAAAAQAH' +
  'AAAAAQAAAAAAAgAHAAcAAQAAAAAABgAPAA4AAQAAAAABAAAGAB0AAwABBAkAAQAOACMAAwABBAkAAgAOADEAAwABBAkABgAeAD8AAwABBAkBAAAMAF1TdHJl' +
  'dGNoUmVndWxhclN0cmV0Y2gtUmVndWxhcldlaWdodABTAHQAcgBlAHQAYwBoAFIAZQBnAHUAbABhAHIAUwB0AHIAZQB0AGMAaAAtAFIAZQBnAHUAbABhAHIA' +
  'VwBlAGkAZwBoAHQAAAIAAAAAAAD/nAAyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAACQAAAABAAAAEAACAAEAFAAAAAh3Z2h0AGQAAABkAAADhAAAAAABAAAB' +
  'AAAAAQAAAAAAGgACAAAAAAAaAAAAAAAMgAEACgAMgABAAACBQQGQAZCAQAGQgYcAAAA='
);

function decoded(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}
