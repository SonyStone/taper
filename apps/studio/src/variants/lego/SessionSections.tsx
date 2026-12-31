import { documentOperations } from '@taperpaint/core/operations/document';
import { onSettled, Show, untrack } from 'solid-js';
import { MixerActions } from '../../features/brush';
import { brushKind } from '../../features/brush-library';
import { DeveloperControls } from '../../features/developer';
import { SmoothnessControls } from '../../features/smoothness';
import { DrawingFolderControls } from '../../features/drawing-folder';
import { FreshTabControls } from '../../features/fresh-tab';
import { GalleryPage, type Gallery } from '../../features/gallery';
import { HistorySourceControl } from '../../features/layers';
import { LiveControls, watchLink } from '../../features/live';
import { PastNotices } from '../../features/notifications';
import { PalmRejectionControls } from '../../features/palm-rejection';
import { PressureCalibrationControls } from '../../features/pressure-calibration';
import { QuickShapeSettings } from '../../features/quickshape';
import type { PaintSession } from '../../features/session';
import { ViewOptionsControls } from '../../features/view-options';
import styles from './LegoStudio.module.css';

/*
 * The session's own settings and commands where the studio shows them: rows of the File menu, sections of the Menu and
 * what the brush in use adds to its settings.
 */

/** Rows of the File menu: keeping the drawing in a folder on disk, and drawing live for viewers of a link. */
export function FileSessionRows(props: { session: PaintSession; onDone: () => void }) {
  const session = untrack(() => props.session);
  const { drawingFolder, live, ready } = session.document;

  return (
    <div class={styles.featureTokens}>
      <DrawingFolderControls
        folder={drawingFolder}
        ready={ready()}
        onAction={(action) => {
          void session.commands.operators.dispatch(documentOperations.folder.id, { action }, { source: 'menu' });
          props.onDone();
        }}
      />
      <LiveControls live={live} link={(room) => watchLink(location, room)} ready={ready()} />
    </div>
  );
}

/**
 * The Menu's Gallery section: the drawings of this device. It stays while they are renamed, copied and deleted;
 * `onDone` closes the Menu once one opened, or was open already.
 */
export function GallerySection(props: { session: PaintSession; gallery: Gallery; onDone: () => void }) {
  const { session, gallery } = untrack(() => props);
  const run = (id: string, params?: object) => session.commands.operators.dispatch(id, params, { source: 'menu' });
  const leave = async (id: string, params?: object) => {
    const { status } = await run(id, params);
    if (status === 'committed' || status === 'noop') {
      props.onDone();
    }
  };
  // The open drawing's card shows it as it is now.
  onSettled(() => void gallery.refresh());

  return (
    <GalleryPage
      drawings={gallery.drawings()}
      currentId={gallery.current()?.id}
      // The session's own notice lies behind the Menu.
      error={session.host.errors.latest()?.message}
      onOpen={(id) => void leave('gallery.openDrawing', { id })}
      onNew={() => void leave('gallery.new')}
      onRename={(id, name) => void run('gallery.rename', { id, name })}
      onDuplicate={(id) => void run('gallery.duplicate', { id })}
      onDelete={(id) => void run('gallery.delete', { id })}
    />
  );
}

/** The Menu's Pen section: the hand that holds the pen, its hover, pressure and QuickShape's hold. */
export function PenSection(props: { session: PaintSession; onCalibrate: () => void }) {
  const session = untrack(() => props.session);
  const { palmSettings, penHover, freshTab, nativeShell, pressureCalibration } = session.host;

  return (
    <div class={styles.featureSection}>
      <PalmRejectionControls
        settings={palmSettings.settings()}
        penHovers={penHover.hovers()}
        onChange={palmSettings.update}
      />
      {/* The Android shell supplies the hover itself. */}
      <Show when={!nativeShell.active}>
        <FreshTabControls auto={freshTab.auto()} onChange={freshTab.setAuto} />
      </Show>
      <PressureCalibrationControls calibrated={!!pressureCalibration.calibration()} onOpen={() => props.onCalibrate()} />
      <QuickShapeSettings
        settings={session.tools.quickShape.settings()}
        onChange={(patch) =>
          void session.commands.operators.dispatch('quickShape.configure', patch, { source: 'menu' })
        }
      />
    </div>
  );
}

/** What the user was told since the page opened. */
export function NotificationsSection(props: { session: PaintSession }) {
  const { notifications } = untrack(() => props.session).host;

  return (
    <div class={styles.featureSection}>
      <PastNotices past={notifications.past()} onForget={notifications.forget} />
    </div>
  );
}

/** How the canvas shows pixels up close, in the Menu's Interface section. */
export function ViewSection(props: { session: PaintSession }) {
  return (
    <div class={styles.featureSection}>
      <ViewOptionsControls
        settings={props.session.document.viewOptions.settings()}
        onChange={(patch) =>
          void props.session.commands.operators.dispatch('view.configure', patch, { source: 'menu' })
        }
      />
    </div>
  );
}

/** The Menu's latency and debugging switches. `onRecord` closes the Menu, which recorded input would otherwise show. */
export function DeveloperSwitches(props: { session: PaintSession; onRecord: () => void }) {
  const session = untrack(() => props.session);
  const { engine, ready } = session.document;
  engine.subscribeTelemetry();

  return (
    <div class={styles.featureSection}>
      <DeveloperControls
        settings={session.host.developer}
        ready={ready()}
        workerEnabled={engine.mode() === 'worker'}
        metrics={engine.metrics()}
        onRecordInput={
          import.meta.env.DEV
            ? () => {
                props.onRecord();
                session.host.recorder.start();
              }
            : undefined
        }
      />
      <SmoothnessControls on={session.host.keepsSmoothness()} dispatch={(id) => void session.commands.operators.dispatch(id, undefined, { source: 'menu' })} />
    </div>
  );
}

/**
 * What the brush in use needs beside its settings: a Mixer Brush its paint, and an eraser from Photoshop the state of
 * the drawing that Erase to History brings back.
 */
export function BrushCompanions(props: { session: PaintSession }) {
  const session = untrack(() => props.session);
  const { operators } = session.commands;
  const { engine, ready } = session.document;
  const mixer = (id: string, params?: unknown) => void operators.dispatch(id, params, { source: 'part' });
  const erasesHistory = () => {
    const brush = session.tools.current();
    return brush.engine?.id === 'abr' && brushKind(brush) === 'eraser';
  };

  return (
    <>
      <Show when={session.tools.mixer.available()}>
        <div class={styles.featureSection}>
          <MixerActions
            disabled={!ready() || engine.commandBusy()}
            onLoad={() => mixer('mixer.command', { action: 'load' })}
            onClean={() => mixer('mixer.command', { action: 'clean' })}
            onPick={() => mixer('mixer.pick')}
          />
        </div>
      </Show>
      <Show when={erasesHistory()}>
        <div class={styles.featureSection}>
          <HistorySourceControl
            state={engine.state()}
            ready={ready()}
            onChange={(id) => void operators.dispatch(documentOperations.historySource.id, { id }, { source: 'part' })}
          />
        </div>
      </Show>
    </>
  );
}
