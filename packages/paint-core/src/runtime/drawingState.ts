import { restoreFeatureData } from '../composition/documentFeature';
import { snapshotDocument, type restoreDocument } from '../storage';
import type { RuntimeState } from './runtimeState';

/** Publishes a settled edit, capturing its tiles unless the caller already pinned them. */
export function publishCommit({ emit }: Pick<RuntimeState, 'emit'>, captured = false) {
  emit({ captureCommit: captured ? undefined : true, statusChanged: true, frameDirty: true, saveDue: true, observersChanged: true });
}

/** Restores hierarchical document state from a loaded drawing. */
export function replaceDocument({ document, modules }: Pick<RuntimeState, 'document' | 'modules'>, next: ReturnType<typeof restoreDocument>) {
  document.replace(next.nodes, next.activeId, next.linearBlending, next.psdIdentity, next.maskTarget,
    restoreFeatureData(modules.features, next.features), next.psdSource, next.brushImages, next.pictures);
  // What was open when the drawing was saved is open again.
  for (const { layerId, camera, contents, changed } of next.opened ?? []) {
    document.enter(layerId, contents, camera, changed);
  }
}

/** Captures the whole drawing, with what is open in it, and the camera for persistence, export or replay. */
export function snapshot({ document, view }: {
  document: Pick<RuntimeState['document'], 'levels' | 'psdIdentity' | 'neededBrushImages' | 'neededPictures'>;
  view: Pick<RuntimeState['view'], 'camera'>;
}) {
  const [drawing, ...inside] = document.levels();
  const { nodes, activeId, maskTarget, psdSource, linearBlending, features } = drawing!;
  const opened = inside.map(({ opened, nodes, activeId, linearBlending, psdSource }) => {
    const { name, width, height } = opened!;
    return { open: opened!, contents: { name, width, height, nodes, activeId, linearBlending, ...(psdSource && { psdSource }) } };
  });
  return snapshotDocument(
    nodes, activeId, view.camera, features, linearBlending, document.psdIdentity(), maskTarget, psdSource,
    document.neededBrushImages(), document.neededPictures(), opened
  );
}

/** Projects the registered document feature values into a state event. */
export function reportedFeatures({ document, modules }: Pick<RuntimeState, 'document' | 'modules'>) {
  return Object.fromEntries(modules.features.map(({ id }) => [id, document.features[id]]));
}
