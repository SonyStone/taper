import { fillShapesBlend } from '@taperpaint/core/blendModes';
import type { GroupBlendMode } from '@taperpaint/core/document';
import { effectNames } from '@taperpaint/core/layerEffects';
import type { VectorShape } from '@taperpaint/core/vectorShapes';
import { createMemo, For, Show, untrack } from 'solid-js';
import { BlendModeGrid, BlendPreview, createBlendPictures } from '../../../features/layers';
import { isText } from '../../../features/text';
import type { LegoServices } from '../LegoServices';
import type { LayersStripExtension } from './layersExtension';
import type { LayersModel } from './layersModel';
import styles from './LayersStrip.module.css';
import { LegoSlider } from './LegoSlider';

/**
 * What the drawing's layers show beyond the shared strip, only on the layers that have it:
 *
 * - Fill beside Opacity, where it does something Opacity does not: in the modes that take it inside the blend, on a
 *   layer with effects, which Fill leaves alone, and where it was lowered already;
 * - the drawing in each blend mode, over the mode's name;
 * - a badge and a page on a layer of shapes, which can be turned into pixels there;
 * - one small badge on a layer that has effects or is more than pixels in the Photoshop document it came from, and one
 *   popover row that opens the details, in place of a control for every such setting.
 */
export function createDocumentExtension(
  { state, blendPictures }: Pick<LegoServices['document'], 'state' | 'blendPictures'>,
  model: Pick<LayersModel, 'properties'>,
  /** Turns the shapes of a vector layer into pixels. */
  rasterize: (id: string) => void
): LayersStripExtension {
  const nodes = createMemo(() => new Map(state().nodes.map((node) => [node.id, node])));
  /** The shapes of the layer `id`, if it is a vector one. */
  const shapes = (id: string) => {
    const node = nodes().get(id);
    return node?.kind === 'raster' ? node.shapes : undefined;
  };

  return {
    badges: (layer) => (
      <Show when={shapesBadge(shapes(layer().id)) ?? badge(nodes().get(layer().id))}>
        {(mark) => (
          <span class={styles.originBadge} title={mark().title}>
            {mark().text}
          </span>
        )}
      </Show>
    ),

    // The same sample as on the blend mode's own button on the board.
    blendPicture: (mode) => <BlendPreview mode={mode.id as GroupBlendMode} linear={state().linearBlending} />,

    blendModes: (view) => (
      <BlendModeGrid
        label="Blend modes"
        modes={view.modes()}
        selected={view.selected()}
        linear={state().linearBlending}
        pictures={() =>
          blendPictures &&
          createBlendPictures({
            draw: blendPictures,
            layer: createMemo(() => view.layer().id),
            modes: createMemo(() => view.modes().map(({ id }) => id as GroupBlendMode)),
            drawing: state
          })
        }
        onSelect={view.choose}
      />
    ),

    blendingSliders(layer) {
      const id = createMemo(() => layer().id);
      const fill = createMemo(() => untrack(() => model.properties)(id()).fill);
      const useful = () => {
        const node = nodes().get(id());
        return !!node && (fillShapesBlend(node.blend) || (node.fill ?? 1) < 1 || !!node.effects || !!node.psd?.effects);
      };
      return (
        <Show when={useful() && fill()}>
          {(field) => <LegoSlider label="Fill" value={field().read()} vertical onChange={field().set} />}
        </Show>
      );
    },

    pages: [
      {
        id: 'shapes',
        title: 'Shapes',
        icon: 'shapes',
        offered: (layer) => !!shapes(layer.id),
        summary: (layer) => {
          const count = shapes(layer().id)?.length ?? 0;
          return count === 1 ? '1 shape' : `${count} shapes`;
        },
        body: () => (
          <div class={styles.originPage}>
            <p>Shapes stay sharp and can be changed with the Shapes tool. As pixels they can be painted on.</p>
          </div>
        ),
        headerAction: { label: 'Turn into pixels', icon: 'pixels', run: ({ id }) => rasterize(id) }
      },
      {
        id: 'photoshop',
        title: 'Photoshop',
        icon: 'layers',
        offered: (layer) => !!badge(nodes().get(layer.id)),
        summary: (layer) => badge(nodes().get(layer().id))?.title,
        body: (layer) => {
          const node = () => nodes().get(layer().id);
          const origin = () => node()?.psd;
          return (
            <div class={styles.originPage}>
              <Show when={effectList(node())}>{(names) => <p>Effects: {names()}. They follow what you paint.</p>}</Show>
              <Show when={contents[origin()?.content === 'text' && origin()?.text ? 'editable-text' : (origin()?.content ?? 'none')]}>
                {(text) => <p>{text()}</p>}
              </Show>
              <Show when={notShown(origin()).length}>
                <p>The canvas does not show these yet. A saved PSD keeps them:</p>
                <ul>
                  <For each={notShown(origin())}>{(name) => <li>{name}</li>}</For>
                </ul>
              </Show>
            </div>
          );
        }
      }
    ]
  };
}

/** The mark of a layer that holds `shapes`, which may all be text. */
function shapesBadge(shapes: readonly VectorShape[] | undefined) {
  return shapes && (shapes.length && shapes.every(isText) ? { text: 'T', title: 'Text' } : { text: 'Sh', title: 'Shapes' });
}

type DocumentNode = ReturnType<LegoServices['document']['state']>['nodes'][number];
type Origin = NonNullable<DocumentNode['psd']>;

/** The badge of a layer that came from Photoshop as more than pixels, and what it stands for; nothing on others. */
function badge(node: DocumentNode | undefined): { text: string; title: string } | undefined {
  const origin = node?.psd;
  const missing = notShown(origin);
  // An adjustment edited here is its settings, whatever document it came from.
  const editable = node?.kind === 'raster' && !!node.adjustmentSettings;
  const kind = origin?.content && !editable ? kinds[origin.content] : undefined;
  const effects = effectList(node);
  if (!kind && !effects && !missing.length) {
    return undefined;
  }

  const name = origin?.label ?? kind?.title;
  return {
    text: kind?.text ?? 'fx',
    title: [name, effects, missing.length ? `${missing.length} not shown` : undefined].filter(Boolean).join(', ')
  };
}

/** The names of the effects the canvas shows on `node`, each once. */
function effectList(node: DocumentNode | undefined): string | undefined {
  return node?.effects && [...new Set(node.effects.map(({ kind }) => effectNames[kind]))].join(', ');
}

/** The settings of a layer that only a saved PSD has, by name. */
function notShown(origin: Origin | undefined): string[] {
  return [...(origin?.effects ?? []), ...(origin?.hidden ?? []).map((setting) => settings[setting])];
}

const kinds = {
  text: { text: 'T', title: 'Text' },
  'smart-object': { text: 'SO', title: 'Smart object' },
  shape: { text: 'Sh', title: 'Shape' },
  fill: { text: 'Fl', title: 'Fill layer' },
  adjustment: { text: 'Adj', title: 'Adjustment' }
} as const;

const settings = {
  'blend-if': 'Blend If',
  knockout: 'Knockout',
  channels: 'Channel restrictions',
  artboard: 'Artboard',
  'clipped-folder': 'Clipping of the folder',
  'blend-mode': 'Its blend mode',
  adjustment: 'This adjustment'
} as const;

const contents: Partial<Record<string, string>> = {
  'editable-text': 'Text, as Photoshop drew it. Press it with the Text tool to change it. It stays text in a saved PSD until you paint on it.',
  text: 'Text with settings that cannot be changed here, such as a warp. It stays text in a saved PSD until you paint on it.',
  'smart-object': 'A smart object, as Photoshop last drew it. It stays one in a saved PSD until you paint on it here.',
  shape: 'A vector shape, as Photoshop last drew it. It stays one in a saved PSD until you paint on it here.',
  fill: 'A fill layer. It stays one in a saved PSD until you paint on it here.',
  adjustment:
    'Recolors the layers below. Paint on its mask to choose where; these settings can only be edited in Photoshop.'
};
