import { errorMessage } from '@taperpaint/solid-gpu/errors';
import { createVirtualList } from '@solid-primitives/virtual';
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show, untrack } from 'solid-js';
import { PanelHeader } from '../../shared/ui/PanelHeader';
import { placePopover } from '../../shared/ui/placePopover';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { builtInFonts, fontLabel, type DeviceFont, type Fonts } from './createFonts';
import { createFontSamples } from './createFontSamples';
import { fontKinds, type CatalogueEntry, type FontKind } from './fontCatalogue';
import styles from './FontPicker.module.css';

/**
 * A button of a `FloatingBar` that shows the font of the text and opens the list of all: those of this device, those of
 * the computer once the browser may show them, and the free catalogue, each named in its own letters. A font that is
 * not here is downloaded when it is chosen. The list narrows by name, by kind and by alphabet; files with fonts are
 * added at its foot.
 */
export function FontPicker(props: {
  fonts: Fonts;
  /** The font of the text, by its name in `Fonts`. */
  font: string;
  /** The font that is being brought. */
  awaited: string | undefined;
  /** Whether text can be written in `font` now. */
  ready: boolean;
  onPick: (name: string) => void;
  /** The list closed, and the keyboard may go back to the text. */
  onClose: () => void;
}) {
  const { fonts } = props;
  const id = createUniqueId();
  const samples = createFontSamples(fonts);
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [kind, setKind] = createSignal<FontKind>();
  const [alphabet, setAlphabet] = createSignal('');
  /** The one section to show. */
  const [place, setPlace] = createSignal<Place>();
  /** What went wrong with the list itself. */
  const [trouble, setTrouble] = createSignal<string>();
  const [working, setWorking] = createSignal(false);
  /** The row the arrow keys are at, among those that are fonts. */
  const [marked, setMarked] = createSignal<string>();
  let button!: HTMLButtonElement;
  let panel!: HTMLDivElement;
  let search!: HTMLInputElement;
  let list!: HTMLDivElement;
  let chooser!: HTMLInputElement;

  const here = () => fonts.device().some(({ name }) => name === props.font);
  const entries = createMemo(() => new Map(fonts.catalogue()?.map((entry) => [entry.name, entry])));
  const alphabets = createMemo(() => [...new Set(fonts.catalogue()?.flatMap(({ alphabets }) => alphabets))].sort());
  const rows = createMemo((): Row[] => {
    const wanted = query().trim().toLowerCase();
    const fits = (name: string, entry: Pick<CatalogueEntry, 'kind' | 'alphabets'> | undefined) =>
      name.toLowerCase().includes(wanted) && (!kind() || entry?.kind === kind()) && (!alphabet() || !!entry?.alphabets.includes(alphabet()));
    const device = fonts.device();
    const kept = new Set(device.map(({ name }) => name));
    const own = device.filter(({ name }) => fits(fontLabel(name), builtIn(name) ?? entries().get(name)));
    const computer = (fonts.computer() ?? []).filter((name) => !kept.has(name) && fits(name, undefined));
    const free = (fonts.catalogue() ?? []).filter((entry) => !kept.has(entry.name) && fits(entry.name, entry));
    if (!wanted) {
      const rank = ({ name }: CatalogueEntry) => (popular.indexOf(name) + 1 || popular.length + 1);
      free.sort((a, b) => rank(a) - rank(b));
    }

    const section = (name: Place, heading: string, rows: Row[]): Row[] =>
      (rows.length && (place() ?? name) === name ? [{ heading }, ...rows] : []);
    return [
      ...section('device', placeNames.device, own.map(({ name, source }): Row => ({ name, source }))),
      ...section('computer', placeNames.computer, computer.map((name): Row => ({ name, source: 'computer', away: true }))),
      ...section('catalogue', `${placeNames.catalogue} · ${free.length}`, free.map((entry): Row => ({ name: entry.name, source: 'catalogue', away: true, entry })))
    ];
  });
  const [virtual, onScroll, { getRowOffset }] = createVirtualList({ items: rows, rootHeight: listHeight, rowHeight, overscanCount: 4 });

  createEffect(rows, () => {
    list.scrollTop = 0;
    setMarked(undefined);
  });

  const pick = (name: string) => {
    props.onPick(name);
    panel.hidePopover();
  };
  const attempt = async (work: () => Promise<unknown>) => {
    setTrouble(undefined);
    setWorking(true);
    try {
      await work();
    } catch (cause) {
      setTrouble(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  };
  const browse = () => attempt(() => fonts.browse().catch((cause: unknown) => {
    throw new Error(`The free catalogue could not be reached: ${errorMessage(cause)}`, { cause });
  }));
  const add = (files: File[]) => attempt(async () => {
    const [name] = await fonts.add(files);
    if (name) {
      pick(name);
    }
  });
  const mark = (step: 1 | -1) => {
    const names = rows().flatMap((row) => fontOf(row)?.name ?? []);
    const at = marked() === undefined ? (step > 0 ? 0 : names.length - 1) : names.indexOf(marked()!) + step;
    const name = names[Math.max(0, Math.min(names.length - 1, at))];
    if (name === undefined) {
      return;
    }

    setMarked(name);
    const top = getRowOffset(rows().findIndex((row) => fontOf(row)?.name === name));
    list.scrollTop = Math.max(Math.min(list.scrollTop, top - rowHeight), top + rowHeight - listHeight);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        class={styles.trigger}
        aria-label={`Font: ${fontLabel(props.font)}`}
        title={here() ? 'Font' : `${props.font} is not on this device. Add its file, or choose another font`}
        aria-haspopup="dialog"
        aria-busy={here() && !props.ready ? 'true' : 'false'}
        popovertarget={id}
      >
        <span class={styles.current}>{fontLabel(props.awaited ?? props.font)}</span>
        <Show when={props.awaited !== undefined} fallback={!here() && <span class={styles.missing} aria-hidden="true">!</span>}>
          <span class={styles.spinner} aria-hidden="true" />
        </Show>
      </button>
      <div
        ref={panel}
        id={id}
        popover
        role="dialog"
        aria-label="Fonts"
        data-pen-buttons
        class={styles.panel}
        onToggle={(event) => {
          if (event.newState !== 'open') {
            setOpen(false);
            setQuery('');
            props.onClose();
            return;
          }

          setOpen(true);
          placePopover(button, panel);
          void browse();
          void showGranted();
          // A finger or a pen would get a keyboard over half of the list.
          if (matchMedia('(pointer: fine)').matches) {
            search.focus();
          }
        }}
      >
        <PanelHeader title="Fonts" onClose={() => panel.hidePopover()} />
        <input
          ref={search}
          class={styles.search}
          type="search"
          placeholder="Search"
          aria-label="Search fonts"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              mark(event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'Enter' && marked() !== undefined) {
              event.preventDefault();
              pick(marked()!);
            }
          }}
        />
        <div class={styles.filters}>
          <For each={fontKinds}>
            {(option) => (
              <button
                type="button"
                aria-pressed={kind() === option ? 'true' : 'false'}
                onClick={() => setKind(kind() === option ? undefined : option)}
              >
                {kindNames[option]}
              </button>
            )}
          </For>
          <select
            aria-label="Where from"
            value={place() ?? ''}
            onChange={(event) => setPlace((event.currentTarget.value || undefined) as Place | undefined)}
          >
            <option value="">From anywhere</option>
            <For each={(['device', 'computer', 'catalogue'] as const).filter((name) => name !== 'computer' || fonts.computer())}>
              {(name) => <option value={name} selected={place() === name}>{placeNames[name]}</option>}
            </For>
          </select>
          <select aria-label="Alphabet" value={alphabet()} onChange={(event) => setAlphabet(event.currentTarget.value)}>
            <option value="">Any alphabet</option>
            <For each={alphabets()}>
              {(name) => <option value={name} selected={alphabet() === name}>{alphabetName(name)}</option>}
            </For>
          </select>
        </div>
        <div ref={list} class={styles.list} style={{ height: `${listHeight}px` }} onScroll={onScroll}>
          <div style={{ height: `${virtual().containerHeight}px` }}>
            <div style={{ transform: `translateY(${virtual().viewerTop}px)` }}>
              <Show when={open()}>
                <For each={virtual().visibleItems} keyed={rowKey}>
                  {(row) => (
                    <Show when={fontOf(row())} fallback={<h3 class={styles.heading}>{headingOf(row())}</h3>}>
                      {(font) => (
                        <FontRow
                          font={font()}
                          samples={samples}
                          chosen={font().name === props.font}
                          marked={font().name === marked()}
                          awaited={font().name === props.awaited}
                          onPick={pick}
                          onRemove={(name) => void attempt(() => fonts.remove(name))}
                        />
                      )}
                    </Show>
                  )}
                </For>
              </Show>
            </div>
          </div>
          <Show when={!rows().length && !working()}>
            <p class={styles.nothing}>No font fits.</p>
          </Show>
        </div>
        <Show when={trouble()}>{(message) => <p class={styles.trouble} role="alert">{message()}</p>}</Show>
        <div class={styles.foot}>
          <button type="button" onClick={() => chooser.click()}>Add font file…</button>
          <Show when={fonts.seesComputer && !fonts.computer()}>
            <button
              type="button"
              onClick={() => void attempt(() => fonts.askComputer().catch((cause: unknown) => {
                throw new Error(`The browser does not show the fonts of this computer: ${errorMessage(cause)}`, { cause });
              }))}
            >
              Fonts of this computer…
            </button>
          </Show>
          <input
            ref={chooser}
            type="file"
            hidden
            multiple
            accept={fontFileTypes}
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = '';
              if (files.length) {
                void add(files);
              }
            }}
          />
        </div>
      </div>
    </>
  );

  /** Shows the fonts of the computer without a press where the browser was allowed to before. */
  async function showGranted() {
    if (!fonts.seesComputer || fonts.computer()) {
      return;
    }

    const { state } = await navigator.permissions.query({ name: 'local-fonts' as PermissionName });
    if (state === 'granted') {
      await attempt(fonts.askComputer);
    }
  }
}

function FontRow(props: {
  /** The same one for as long as the row is there. */
  font: ListedFont;
  samples: ReturnType<typeof createFontSamples>;
  chosen: boolean;
  marked: boolean;
  awaited: boolean;
  onPick: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const { name, source, away, entry } = untrack(() => props.font);
  /** The page can use the fonts of the computer as they are. */
  const installed = away && source === 'computer';
  const [family, setFamily] = createSignal(installed ? JSON.stringify(name) : undefined);
  if (!installed) {
    // A row that only flies by needs no font.
    const timer = setTimeout(() => void props.samples.familyOf(name, entry).then(setFamily), restMs);
    onCleanup(() => clearTimeout(timer));
  }

  return (
    <div class={styles.row} data-marked={props.marked ? '' : undefined}>
      <button
        type="button"
        class={styles.choice}
        aria-pressed={props.chosen ? 'true' : 'false'}
        title={away && source === 'catalogue' ? `${name}. Downloads when chosen` : fontLabel(name)}
        onClick={() => props.onPick(name)}
      >
        <span style={{ 'font-family': family() }}>{fontLabel(name)}</span>
        <Show when={props.awaited}><span class={styles.spinner} aria-hidden="true" /></Show>
      </button>
      <Show when={!away && source !== 'built-in' && !props.chosen}>
        <button type="button" class={styles.remove} aria-label={`Remove ${name} from this device`} title="Remove from this device" onClick={() => props.onRemove(name)}>
          <SketchIcon name="trash" size={16} />
        </button>
      </Show>
    </div>
  );
}

type Row = { heading: string } | ListedFont;

type ListedFont = {
  name: string;
  source: DeviceFont['source'];
  /** It is not on this device yet. */
  away?: boolean;
  entry?: CatalogueEntry;
};

function builtIn(name: string): Pick<CatalogueEntry, 'kind' | 'alphabets'> | undefined {
  const font = Object.entries(builtInFonts).find(([key]) => key === name)?.[1];
  return font && { kind: font.kind, alphabets: ['latin', 'cyrillic'] };
}

function fontOf(row: Row): ListedFont | undefined {
  return 'name' in row ? row : undefined;
}

function headingOf(row: Row): string | undefined {
  return 'heading' in row ? row.heading : undefined;
}

/** Rows that say the same are the same row, whenever the list is made anew. */
function rowKey(row: Row): string {
  return 'name' in row ? `${row.source}/${row.away ? 'away' : 'here'}/${row.name}` : `heading/${row.heading}`;
}

type Place = 'device' | 'computer' | 'catalogue';
const placeNames: Record<Place, string> = { device: 'On this device', computer: 'On this computer', catalogue: 'Free catalogue' };

/** What a chooser of font files accepts. */
export const fontFileTypes = '.ttf,.otf,.ttc,.otc';

export function isFontFile({ name }: File): boolean {
  return fontFileTypes.split(',').some((ending) => name.toLowerCase().endsWith(ending));
}

const kindNames: Record<FontKind, string> = {
  'sans-serif': 'Sans', serif: 'Serif', display: 'Display', handwriting: 'Handwritten', monospace: 'Mono'
};

/** `latin-ext` as `Latin ext`. */
function alphabetName(name: string): string {
  const words = name.replaceAll('-', ' ');
  return words[0]!.toUpperCase() + words.slice(1);
}

/** In CSS pixels, as the style sheet has them. */
const rowHeight = 40;
const listHeight = 320;
const restMs = 120;

/** Shown first, ahead of the thousands that follow by name. */
const popular = [
  'Roboto', 'Open Sans', 'Montserrat', 'Poppins', 'Lato', 'Nunito', 'Rubik', 'Raleway', 'Oswald', 'Ubuntu', 'PT Sans', 'Fira Sans',
  'IBM Plex Sans', 'Noto Sans', 'Exo 2', 'Bebas Neue', 'Anton', 'Russo One', 'Playfair Display', 'Merriweather', 'PT Serif', 'EB Garamond',
  'Cormorant', 'Alegreya', 'Yeseva One', 'Lobster', 'Pacifico', 'Comfortaa', 'Caveat', 'Amatic SC', 'Dancing Script', 'Marck Script',
  'Bad Script', 'Neucha', 'Permanent Marker', 'Press Start 2P', 'Fira Code'
];
