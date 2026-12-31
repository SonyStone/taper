import type { PaintSymmetry } from '@taperpaint/core/symmetry';
import { For, merge, Show } from 'solid-js';
import { dispatchPropertyWrite } from '../../../features/operators';
import { isPicture } from '../../../features/pictures';
import { path, symmetryModeSchema } from '../../../features/properties';
import { SketchIcon, type SketchIconName } from '../../../shared/ui/SketchIcon';
import { SymmetryPanel } from '../../../features/symmetry';
import { PanelHeader } from '../../../shared/ui/PanelHeader';
import type { Span } from '../board';
import { FileMenu } from '../FileMenu';
import { useGrid } from '../grid';
import { FolderButtonPart } from '../layers/LayerOpenerPart';
import type { LegoServices } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { anyRoom, lookFits, type LookSpec } from '../looks';
import { actionNameStyle, fitText } from '../textFit';
import { definePart, type PartBinding, type PartGroup } from './definition';
import { PresetPart, presetNeeds } from './presets';

/**
 * Symmetry's looks: the toggle, and with room for a list of the modes under it, wide enough for "Horizontal" and two
 * rows high, the toggle and that list. Declared before the definitions, which read it as they are made.
 */
const symmetryLooks: readonly LookSpec[] = [
  { id: 'button', label: 'Button', min: anyRoom },
  { id: 'modes', label: 'Modes', min: { width: 88, height: 56 } }
];

/**
 * Actions pressed several times in a row, or adjusted while they show their state: the pen menu stays for them.
 * Declared before the definitions, which read it as they are made.
 */
const repeatedActions: ReadonlySet<string> = new Set(['undo', 'redo', 'quickshape', 'mixing']);

/** Tools worth a moment between strokes of another. */
const lentTools: ReadonlySet<string> = new Set(['eraser', 'lasso', 'fill', 'gradient', 'shape']);

/** Single-command definitions. Each binding reads only the capability needed by its button. */
export const actionParts = [
  action(
    'brush-editor',
    'brush',
    'Brush settings',
    'sliders',
    (s, f) => ({ onPress: f.command(() => s.operators.dispatch('studio.openBrushEditor', undefined, { source: 'part' })) }),
    undefined,
    { columns: 3, rows: 1 }
  ),
  action(
    'file',
    'file',
    'File',
    'paper',
    () => ({}),
    {
      needs: (s, f) => ({
        get ready() {
          return s.document.ready();
        },
        get gallery() {
          return s.operators.canRun('studio.openGallery')
            ? f.command(() => s.operators.dispatch('studio.openGallery', undefined, { source: 'part' }))
            : undefined;
        },
        get newDrawing() {
          return s.operators.canRun('studio.openGallery')
            ? f.command(() => s.operators.dispatch('gallery.new', undefined, { source: 'part' }))
            : undefined;
        },
        import: f.command((file: File) =>
          s.operators.dispatch(isPicture(file) ? 'file.openPicture' : 'file.import', { file }, { source: 'part' })
        ),
        download: f.command(() => s.operators.dispatch('file.download', undefined, { source: 'part' })),
        png: f.command(() => s.operators.dispatch('file.exportPng', undefined, { source: 'part' })),
        psd: f.command(() => s.operators.dispatch('file.exportPsd', undefined, { source: 'part' })),
        get svg() {
          return s.operators.canRun('file.exportSvg')
            ? f.command(() => s.operators.dispatch('file.exportSvg', undefined, { source: 'part' }))
            : undefined;
        },
        get copy() {
          return s.operators.canRun('file.copyPicture')
            ? f.command(() => s.operators.dispatch('file.copyPicture', undefined, { source: 'part' }))
            : undefined;
        },
        get share() {
          return s.operators.canRun('file.sharePicture')
            ? f.command(() => s.operators.dispatch('file.sharePicture', undefined, { source: 'part' }))
            : undefined;
        },
        place: f.command((file: File) => s.operators.dispatch('file.placeImage', { file }, { source: 'part' })),
        editLayout: f.command(() => s.operators.dispatch('studio.editLayout', undefined, { source: 'part' })),
        options: f.command(() => s.operators.dispatch('studio.openOptions', undefined, { source: 'part' })),
        onDone: f.onDone
      }),
      View: FileMenu
    },
    { columns: 2, rows: 1 }
  ),
  // The brush in use, by its stroke and name: a press takes the brush up, and with it in hand opens the library. Its own
  // tile rather than a named button, so that what it opens and what is drawn with are seen at once.
  definePart({
    kind: 'action:brushes',
    family: 'action',
    group: 'brush',
    section: 'Tools',
    label: 'Brushes',
    icon: 'brush',
    opensPanel: true,
    endsMenu: true,
    defaultSpan: { columns: 3, rows: 1 },
    needs: (s, f) =>
      merge(presetNeeds(s, f, () => s.tools.preset()), {
        label: 'Brushes',
        get refusal() {
          return s.tools.refusal('brush');
        },
        onOpen: f.command((anchor: Element) => {
          const current = s.tools.current();
          if (current !== 'brush' && current !== 'eraser') {
            void s.operators.dispatch('tool.choose', { tool: 'brush' }, { source: 'part' });
            return;
          }

          f.onPopup(anchor, { kind: 'part', partKind: f.kind });
        })
      }),
    View: PresetPart
  }),
  definePart({
    kind: 'action:symmetry',
    family: 'action',
    group: 'aids',
    section: 'Tools',
    label: 'Symmetry',
    icon: 'symmetry',
    looks: { looks: symmetryLooks, auto: (room) => (lookFits(symmetryLooks[1]!, room) ? 'modes' : 'button') },
    needs: (s, f) => {
      const symmetry = s.properties.bind(path.symmetry.mode);
      return {
        get span() {
          return f.span;
        },
        get mode() {
          return symmetry.read();
        },
        get disabled() {
          return !symmetry.available();
        },
        get showModes() {
          return f.look === 'modes';
        },
        onToggle: f.command((anchor: Element) => {
          const turnsOn = symmetry.read() === 'off';
          const toggled = s.operators.dispatch('symmetry.toggle', undefined, { source: 'part' });
          // The compact button has no room for the axes: turning them on shows their settings beside it.
          if (turnsOn && f.look !== 'modes') {
            f.onPopup(anchor, { kind: 'part', partKind: f.kind });
          }

          return toggled;
        }),
        onSettings: (anchor: Element) => f.onPopup(anchor, { kind: 'part', partKind: f.kind }),
        onMode: f.command((mode: PaintSymmetry['mode']) => dispatchPropertyWrite(s.operators, symmetry, mode, 'part'))
      };
    },
    View: SymmetryPart,
    popup: {
      aside: true,
      needs: (s, f) => ({
        get symmetry() {
          return s.document.symmetry.settings();
        },
        get disabled() {
          return !s.document.canUpdateFeatures();
        },
        get inactive() {
          return !s.document.symmetry.followed();
        },
        get viewCenter() {
          return s.document.symmetry.viewCenter();
        },
        onChange: f.command((settings: PaintSymmetry) =>
          s.operators.dispatch('symmetry.configure', settings, { source: 'part' })
        ),
        onDone: f.onDone
      }),
      View: (props) => (
        <div class={styles.featurePopup}>
          <PanelHeader title="Symmetry" onClose={props.onDone} />
          <div class={styles.featureSection}>
            <SymmetryPanel {...props} compact />
          </div>
        </div>
      )
    }
  }),
  // The first press shows the guide and sets it up; with the guide on, a press shows or hides its handles.
  action('perspective', 'aids', 'Perspective', 'vanishing', (s, f) => ({
    get active() {
      return s.document.perspective().on;
    },
    get disabled() {
      return !s.document.canUpdateFeatures();
    },
    onPress: f.command(() => {
      if (s.document.perspective().on) {
        s.workspace.adjustPerspective(!s.workspace.adjustingPerspective());
        return undefined;
      }

      s.workspace.adjustPerspective(true);
      return s.operators.dispatch('perspective.toggle', undefined, { source: 'part' });
    })
  })),
  // Opens the Menu: on this device's drawings, or for a host with one drawing, on the editor's own settings.
  action('options', 'interface', 'Menu', 'menu', (s, f) => ({
    onPress: f.command(() =>
      s.operators.dispatch(
        s.operators.canRun('studio.openGallery') ? 'studio.openGallery' : 'studio.openOptions',
        undefined,
        { source: 'part' }
      )
    )
  })),
  definePart({
    kind: 'action:folder',
    family: 'action',
    group: 'interface',
    section: 'Tools',
    label: 'Drawer button',
    icon: 'folder',
    defaultSpan: { columns: 1, rows: 1 },
    owned: { title: 'Drawer', parts: [] },
    needs: (_s, f) => ({
      get span() {
        return f.span;
      },
      get open() {
        return f.open;
      },
      onOpen: f.onOpen
    }),
    View: FolderButtonPart
  }),
  action('zen', 'view', 'Zen', 'zen', (s, f) => ({
    get active() {
      return s.workspace.zen();
    },
    get disabled() {
      return !s.operators.canRun('studio.toggleZen');
    },
    onPress: f.command(() => s.operators.dispatch('studio.toggleZen', undefined, { source: 'part' }))
  })),
  action('lagged', 'interface', 'It lagged', 'lagged', (s, f) => ({
    title: 'It lagged: note this moment in the smoothness log',
    get disabled() {
      return !s.operators.canRun('smoothness.mark');
    },
    onPress: f.command(() => void s.operators.dispatch('smoothness.mark', undefined, { source: 'part' }))
  })),
  action('fullscreen', 'view', 'Full screen', 'fullscreen', (s, f) => {
    const fullscreen = s.properties.bind(path.view.fullscreen);
    return {
      get icon(): SketchIconName {
        return fullscreen.read() ? 'fullscreenExit' : 'fullscreen';
      },
      get active() {
        return fullscreen.read();
      },
      get disabled() {
        return !s.operators.canRun('view.toggleFullscreen');
      },
      // The browser takes full screen only from the press itself, so the request starts inside the click.
      onPress: f.command(() => s.operators.dispatch('view.toggleFullscreen', undefined, { source: 'part' }))
    };
  }),
  readout('zoom', 'Zoom', 'zoom', (s, f) => {
    const zoom = s.properties.bind(path.view.zoom);
    return {
      get text() {
        return zoom.display.format(zoom.read());
      },
      get disabled() {
        return Math.abs(zoom.read() - 1) < 0.005;
      },
      onPress: f.command(() => s.operators.dispatch('camera.resetZoom', undefined, { source: 'part' }))
    };
  }),
  readout('rotation', 'Rotation', 'rotate', (s, f) => {
    const angle = s.properties.bind(path.view.angle);
    return {
      get text() {
        return angle.display.format(angle.read());
      },
      get disabled() {
        return Math.abs(angle.read()) <= 0.005;
      },
      onPress: f.command(() => s.operators.dispatch('camera.resetRotation', undefined, { source: 'part' }))
    };
  }),
  // Mirrors what is seen, not the drawing: mistakes in the shapes show at once.
  action('flip', 'view', 'Flip view', 'mirror', (s, f) => {
    const mirrored = s.properties.bind(path.view.mirrored);
    return {
      get active() {
        return mirrored.read();
      },
      onPress: f.command(() => s.operators.dispatch('camera.toggleMirror', undefined, { source: 'part' }))
    };
  }),
  action('quickshape', 'aids', 'QuickShape', 'quickshape', (s, f) => ({
    get active() {
      return s.tools.quickShape();
    },
    onPress: f.command(() => s.operators.dispatch('quickShape.toggle', undefined, { source: 'part' }))
  })),
  // Opens the brush panel on its Pen page, the one place where pen pressure is measured and edited.
  action('pressure', 'pen', 'Pressure calibration', 'pressure', (s, f) => ({
    onPress: f.command(() => s.operators.dispatch('studio.openPen', undefined, { source: 'part' }))
  })),
  // Not a toggle: what a second press would go back to is no other tool of this kind.
  action('select', 'tools', 'Select', 'select', (s, f) => ({
    get active() {
      return s.tools.current() === 'select';
    },
    onPress: f.command(() => s.operators.dispatch('tool.choose', { tool: 'select' }, { source: 'part' }))
  }), undefined, { columns: 3, rows: 1 }),
  tool('eraser', 'Eraser', 'erase', { columns: 3, rows: 1 }),
  tool('lasso', 'Lasso', 'lasso'),
  tool('fill', 'Fill', 'fill'),
  tool('gradient', 'Gradient', 'gradient'),
  tool('shape', 'Shapes', 'shapes'),
  tool('text', 'Text', 'text'),
  action('transform', 'tools', 'Transform', 'move', (s, f) => ({
    get active() {
      return s.tools.transforming();
    },
    onPress: f.command(() => s.operators.dispatch('transform.toggle', undefined, { source: 'part' }))
  })),
  action('undo', 'history', 'Undo', 'undo', (s, f) => ({
    get disabled() {
      return !s.document.canUndo();
    },
    onPress: f.command(() => s.operators.dispatch('history.undo', undefined, { source: 'part' }))
  })),
  action('redo', 'history', 'Redo', 'redo', (s, f) => ({
    get disabled() {
      return !s.document.canRedo();
    },
    onPress: f.command(() => s.operators.dispatch('history.redo', undefined, { source: 'part' }))
  })),
  // A history action, so it fuses with Undo and Redo rather than with the drawing tools.
  tool('local-undo', 'Local undo', 'localUndo', { columns: 3, rows: 1 }, 'history'),
  action('mixing', 'colors', 'Mixing', 'mixing', (s, f) => ({
    get active() {
      return s.workspace.isWindowOpen('palette');
    },
    onPress: f.command(() => s.operators.dispatch('window.toggle', { id: 'palette' }, { source: 'part' }))
  }))
];

/**
 * Controlled action look. Its callback owns command policy; the view only sizes and labels the button. Beside the
 * icon it names the action (or its status) when the name fits the room the button leaves it, the short name (or
 * `statusShort`) when only that fits, and nothing otherwise.
 */
export function ActionPart(props: {
  label: string;
  /** A shorter name, shown when the label does not fit. */
  short?: string;
  icon: SketchIconName;
  span: Span;
  active?: boolean;
  disabled?: boolean;
  /** Why the action does nothing now, as the end of a sentence about it, which disables it. */
  refusal?: string | undefined;
  onPress: (anchor: Element) => void;
  status?: string;
  /** A shorter status, shown when `status` does not fit. */
  statusShort?: string;
}) {
  const grid = useGrid();
  const name = () =>
    fitText(
      grid.length(props.span.columns) - actionChrome(grid.cell()),
      actionNameStyle,
      props.status ?? props.label,
      props.status ? props.statusShort : props.short
    );
  return (
    <button
      type="button"
      data-pen-button
      class={styles.action}
      data-active={props.active ? '' : undefined}
      disabled={props.disabled || props.refusal !== undefined}
      aria-pressed={props.active === undefined ? undefined : props.active ? 'true' : 'false'}
      title={props.refusal !== undefined ? `${props.label} ${props.refusal}` : props.status ? `${props.label}: ${props.status}` : props.label}
      aria-label={props.label}
      onClick={(event) => props.onPress(event.currentTarget)}
    >
      <SketchIcon
        name={props.icon}
        size={Math.min(40, 20 + (Math.min(props.span.columns, props.span.rows) - 1) * 10)}
      />
      <Show when={name()}>{(shown) => <span class={styles.name}>{shown()}</span>}</Show>
    </button>
  );
}

/**
 * The pixels `.action` keeps from its name at a grid cell of `cell` pixels: the icon's 20 px as a one-cell tile centers
 * them, the gap, and the padding after the name.
 */
function actionChrome(cell: number) {
  return (cell - 20) / 2 + 20 + 6 + 2;
}

/**
 * Shorter names of the actions whose names are long, shown where only these fit. No short name is another part's
 * name or short name, so two parts never show the same caption: Brush settings is "Settings", the editor's own
 * settings are in the "Menu".
 */
export const shortNames: Readonly<Record<string, string>> = {
  'brush-editor': 'Settings',
  pressure: 'Pressure'
};

function action<N extends object, P extends object = N>(
  id: string,
  group: PartGroup,
  label: string,
  icon: SketchIconName,
  needs: (services: LegoServices, frame: PartBinding) => N,
  popup?: {
    needs: (services: LegoServices, frame: PartBinding) => P;
    View: (props: P) => ReturnType<typeof ActionPart>;
  },
  defaultSpan?: Span
) {
  return definePart({
    kind: `action:${id}`,
    family: 'action',
    group,
    section: 'Tools',
    label,
    icon,
    defaultSpan,
    endsMenu: !repeatedActions.has(id),
    lends: lentTools.has(id),
    popup,
    needs: (services, frame) =>
      merge(
        {
          label,
          short: shortNames[id],
          icon,
          get span() {
            return frame.span;
          },
          onPress: (anchor: Element) => frame.onPopup(anchor, { kind: 'part', partKind: frame.kind })
        },
        needs(services, frame)
      ),
    View: ActionPart
  });
}

/**
 * A number of the canvas view that a press returns to its rest: the zoom level to 100%, the rotation to 0°. The part
 * shows the number, alone in one cell and beside its icon with more room, and is inert while the view is at rest.
 */
function readout(
  id: string,
  label: string,
  icon: SketchIconName,
  needs: (services: LegoServices, frame: PartBinding) => { text: string; disabled: boolean; onPress: () => void }
) {
  return definePart({
    kind: `action:${id}`,
    family: 'action',
    group: 'view',
    section: 'Tools',
    label,
    icon,
    defaultSpan: { columns: 2, rows: 1 },
    needs: (services, frame) =>
      merge(
        {
          label,
          icon,
          get span() {
            return frame.span;
          }
        },
        needs(services, frame)
      ),
    View: ReadoutPart
  });
}

function ReadoutPart(props: {
  label: string;
  icon: SketchIconName;
  span: Span;
  text: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const grid = useGrid();
  const width = () => grid.length(props.span.columns);
  /** The number beside the icon where both fit, else the number alone, else the icon. */
  const withIcon = () => fitText(width() - actionChrome(grid.cell()), actionNameStyle, props.text) !== undefined;
  const alone = () => fitText(width() - 2 * 4, actionNameStyle, props.text);

  return (
    <button
      type="button"
      data-pen-button
      class={styles.action}
      disabled={props.disabled}
      title={`Reset ${props.label.toLowerCase()}`}
      aria-label={`${props.label} ${props.text}`}
      onClick={() => props.onPress()}
    >
      <Show when={withIcon() || !alone()}>
        <SketchIcon name={props.icon} size={20} />
      </Show>
      <Show when={alone()}>{(shown) => <span class={styles.name}>{shown()}</span>}</Show>
    </button>
  );
}

/** A part that selects the tool `id` while active; `group` sets which neighbours it fuses with (default `tools`). */
function tool(
  id: 'eraser' | 'lasso' | 'fill' | 'gradient' | 'shape' | 'text' | 'local-undo',
  label: string,
  icon: SketchIconName,
  defaultSpan?: Span,
  group: PartGroup = 'tools'
) {
  return action(
    id,
    group,
    label,
    icon,
    (services, frame) => ({
      get active() {
        return services.tools.current() === id;
      },
      get refusal() {
        return services.tools.refusal(id);
      },
      onPress: frame.command(() => services.operators.dispatch('tool.toggle', { tool: id }, { source: 'part' }))
    }),
    undefined,
    defaultSpan
  );
}


/** Compact toggle with a mode label; the larger look also chooses the symmetry axes. */
function SymmetryPart(props: {
  span: Span;
  mode: PaintSymmetry['mode'];
  showModes: boolean;
  /** Prevents native input changes while the session rejects document commands. */
  disabled: boolean;
  onToggle: (anchor: Element) => void;
  /** Opens the axes' settings, from the look with the modes. */
  onSettings: (anchor: Element) => void;
  onMode: (mode: PaintSymmetry['mode']) => void;
}) {
  return (
    <div class={styles.symmetryPart} data-modes={props.showModes ? '' : undefined}>
      <ActionPart
        label="Symmetry"
        icon="symmetry"
        span={props.span}
        active={props.mode !== 'off'}
        disabled={props.disabled}
        status={
          props.mode === 'off' || props.showModes
            ? undefined
            : symmetryModeLabels[props.mode]
        }
        onPress={props.onToggle}
      />
      <Show when={props.showModes}>
        <select
          aria-label="Paint symmetry mode"
          disabled={props.disabled}
          value={props.mode}
          onChange={(event) => {
            const mode = symmetryModeSchema.options.find((option) => option === event.currentTarget.value);

            if (mode) {
              props.onMode(mode);
            }
          }}
        >
          <For each={symmetryModeSchema.options}>
            {(mode) => <option value={mode}>{symmetryModeLabels[mode]}</option>}
          </For>
        </select>
        <button
          type="button"
          data-pen-button
          class={styles.symmetrySettings}
          aria-label="Symmetry settings"
          title="Symmetry settings"
          disabled={props.disabled}
          onClick={(event) => props.onSettings(event.currentTarget)}
        >
          <SketchIcon name="sliders" size={16} />
        </button>
      </Show>
    </div>
  );
}

const symmetryModeLabels = {
  off: 'Off',
  vertical: 'Vertical',
  horizontal: 'Horizontal',
  dual: 'Dual axis',
  diagonal: 'Diagonal',
  radial: 'Radial',
  mandala: 'Mandala'
} satisfies Record<PaintSymmetry['mode'], string>;
