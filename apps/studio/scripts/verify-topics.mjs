import { readdirSync, readFileSync } from 'node:fs';

/**
 * Which checks a changed file asks for. `targets` are the workspace packages whose types and unit tests run, or single
 * steps by ID; `*` runs everything. The first match wins, and a path that nothing names runs everything too. With
 * `browser`, the change can reach the editor: the end-to-end specs of its topic run ({@link specsOf}), and the GPU
 * verifications when it can change rendering ({@link renders}).
 */
export const affectedPaths = [
  { pattern: /^(?!(?:.*\/)?src\/).*\.(?:md|rst)$/i, targets: [] },
  { pattern: /^(?!(?:.*\/)?src\/)(?:.*\/)?docs\/.*\.(?:avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i, targets: [] },
  // No check here builds the Android shell.
  { pattern: /^apps\/android\//, targets: [] },
  // A unit test changes nothing the browser runs.
  { pattern: /^apps\/studio\/src\/.*\.test\.tsx?$/, targets: ['paint-typecheck', 'paint-unit'] },
  { pattern: /^packages\/paint-core\/src\/.*\.test\.tsx?$/, targets: ['paint-core-typecheck', 'paint-core-unit'] },

  { pattern: /^apps\/studio\/scripts\/verify-(?:paint|topics)\.mjs$/, targets: ['scripts-node'] },
  { pattern: /^apps\/studio\/scripts\/verify-paint\.test\.mjs$/, targets: ['scripts-node'] },
  { pattern: /^apps\/studio\/scripts\/paint-introspect(?:\.test)?\.mjs$/, targets: ['scripts-node'] },
  { pattern: /^apps\/studio\/scripts\/compare-brush-performance/, targets: ['scripts-node'] },
  { pattern: /^apps\/studio\/(?:scripts\/paint-session\.mjs|tests\/gpu\/paint-session\.test\.mjs)$/, targets: ['session'] },
  { pattern: /^apps\/studio\/scripts\/paint-devtools\/(?:limits|credential)\.(?:mjs|d\.mts)$/, targets: ['paint'], browser: true },
  { pattern: /^apps\/studio\/scripts\/paint-devtools\/bridgeClient\.mjs$/, targets: ['devtools-node', 'paint-unit'], browser: true },
  { pattern: /^apps\/studio\/scripts\/paint-devtools(?:\/|-mcp\.mjs$)/, targets: ['devtools-node'], browser: true },
  { pattern: /^apps\/studio\/(?:scripts\/browser\/|playwright\.config\.ts$)/, targets: ['paint', 'e2e', 'gpu'] },
  { pattern: /^apps\/studio\/tests\/e2e\/support\//, targets: ['paint-typecheck', 'e2e'] },
  { pattern: /^apps\/studio\/tests\/e2e\//, targets: ['paint-typecheck'], browser: true },
  { pattern: /^apps\/studio\/tests\/(?:gpu|browser\/(?:harness|verifications|main|open))/, targets: ['paint-typecheck', 'gpu'] },
  { pattern: /^apps\/studio\/tests\/browser\/live/, targets: ['live'] },
  { pattern: /^apps\/studio\/tests\/browser\//, targets: ['paint-typecheck', 'lego'] },
  { pattern: /^apps\/studio\//, targets: ['paint'], browser: true },

  { pattern: /^packages\/pressure-calibration\//, targets: ['pressure-calibration', 'paint'], browser: true },
  { pattern: /^packages\/brush-preview\//, targets: ['brush-preview', 'pressure-calibration', 'paint'], browser: true },
  { pattern: /^packages\/paint-live\//, targets: ['paint-live', 'paint'], browser: true },
  { pattern: /^packages\/geometry\//, targets: ['geometry', 'paint'], browser: true },
  { pattern: /^packages\/paint-core\//, targets: ['paint-core', 'brush-preview', 'pressure-calibration', 'paint'], browser: true },
  { pattern: /^packages\/paint-gpu\//, targets: ['paint-gpu', 'paint-core', 'brush-preview', 'pressure-calibration', 'paint'], browser: true },
  { pattern: /^packages\/solid-gpu\//, targets: ['solid-gpu', 'paint-core', 'brush-preview', 'pressure-calibration', 'paint'], browser: true },
  {
    pattern: /^packages\/(?:abr-(?:brush|paint|parser)|chroma|psd)\//,
    targets: ['formats', 'paint-core', 'brush-preview', 'pressure-calibration', 'paint'],
    browser: true
  }
];

/**
 * The end-to-end specs, by name without `.spec.ts`, that cover what `file` does: those that say so themselves (see
 * {@link specsCovering}), those of its first topic, or {@link smokeSpecs} when there are none. They sample the editor while
 * work goes on; the whole core suite runs before a merge.
 */
export function specsOf(file) {
  const spec = /^apps\/studio\/tests\/e2e\/([\w-]+)\.spec\.ts$/.exec(file)?.[1];
  if (spec) {
    return [spec];
  }

  const feature = /^apps\/studio\/src\/features\/([\w-]+)\//.exec(file)?.[1];
  const own = feature ? specsCovering(feature) : [];
  const { specs = [], features = [] } = topics.find(({ pattern }) => pattern.test(file)) ?? {};
  const found = [...new Set([...own, ...specs, ...features.flatMap(specsCovering)])];
  return found.length ? found : smokeSpecs;
}

/**
 * The specs that begin with `// Covers: ` and name this feature of Studio, by its folder, among others. A new feature gets
 * its checks so, with no line in {@link topics}.
 */
export function specsCovering(feature) {
  return coverage().filter(({ features }) => features.includes(feature)).map(({ spec }) => spec);
}

let covered;
/** The specs that say what they cover, each with the features it names. */
export function coverage() {
  covered ??= readdirSync(specsFolder).filter((name) => name.endsWith('.spec.ts')).flatMap((name) => {
    const features = /^\/\/ Covers: (.+)\n/.exec(readFileSync(new URL(name, specsFolder), 'utf8'))?.[1].split(', ');
    return features ? [{ spec: name.slice(0, -'.spec.ts'.length), features }] : [];
  });
  return covered;
}

const specsFolder = new URL('../tests/e2e/', import.meta.url);

/** Draws, edits, undoes, masks and reloads: what a change of a shared part would break first. */
export const smokeSpecs = ['lego-vertical-slice', 'operators', 'tool-edges'];

/**
 * Whether a change of `file` can change pixels: the shaders and renderer, the brushes, and the model of layers, masks
 * and tiles they draw from.
 */
export function renders(file) {
  return rendering.some((pattern) => pattern.test(file));
}

/**
 * Topics of the files the browser runs that no spec names itself. The first match wins, so a narrow one goes before a
 * wide one. `features` stands for the specs that cover those.
 */
export const topics = [
  // Studio's features
  { pattern: /^apps\/studio\/scripts\/paint-devtools/, specs: ['devtools-mcp'] },
  { pattern: /\/features\/(?:brush-library\/(?:retouchPresets|brushKind)|properties\/brushStrength)/, specs: ['brush-panel', 'retouch-tools', 'saved-value'] },
  { pattern: /\/features\/(?:abr|brush|brush-editor|brush-library|brush-size|stroke-redraw)\//, specs: ['brush-panel', 'saved-value', 'stroke-redraw', 'there-and-back'] },
  { pattern: /\/features\/(?:color|color-wheel|coolorus-wheel|hue-triangle|mixing-palette)\//, specs: ['pen-menu', 'there-and-back'] },
  { pattern: /\/features\/(?:fill|gradient|hidden-layer|local-undo|selection)\/|\/shared\/(?:floodFill|sampleArea|paintTools)/, specs: ['session-features', 'tool-edges'] },
  { pattern: /\/features\/(?:fonts|text)\/|\/paint-core\/src\/psdText/, specs: ['fonts', 'text', 'psd-text', 'dropped-files'] },
  { pattern: /\/features\/dropped-files\//, specs: ['dropped-files', 'fonts', 'smart-contents', 'smart-objects'] },
  { pattern: /\/features\/smart-objects\/|^packages\/paint-core\/src\/(?:gpu\/surround|runtime\/contentsService)/, specs: ['smart-contents'] },
  { pattern: /^packages\/paint-core\/src\/(?:smartObject|composition\/placeImageEdit)/, specs: ['dropped-files', 'pictures', 'smart-contents', 'smart-objects', 'trace-picture'] },
  { pattern: /^packages\/paint-core\/src\/gpu\/shape/, specs: ['line-width', 'shape-gradient', 'shapes', 'svg-files', 'vector-display'] },
  { pattern: /^packages\/paint-core\/src\/(?:vector|shapeMatrix)/, features: ['shapes'] },
  { pattern: /^packages\/geometry\//, specs: ['line-width', 'parallel-outline', 'pen-paths', 'pencil-lines', 'shape-areas', 'shape-combine', 'shape-outlines', 'svg-files', 'trace-picture'] },
  { pattern: /^packages\/paint-core\/src\/pathFit/, features: ['pencil'] },
  { pattern: /^packages\/paint-core\/src\/resample\/warp/, features: ['bend'] },
  { pattern: /^packages\/paint-core\/src\/(?:lineStrokes|penTrace|brushImages|pressureWidths|vectorBrush|shownThrough|strokePrint|gpu\/strokePrints|runtime\/(?:strokeLayerService|strokeSketch|strokePrints|strokeRefinement|strokeSources|strokePicture|strokeLines))/, features: ['stroke-layers'] },
  { pattern: /\/features\/engine\/sharedShapes/, specs: ['stroke-layers', 'shapes'] },
  { pattern: /^packages\/paint-core\/src\/(?:bezier|vectorCorners)/, features: ['pen'] },
  { pattern: /\/features\/transform\/|^packages\/paint-core\/src\/resample\//, specs: ['large-transform', 'pen-buttons', 'there-and-back', 'shapes', 'transform-mask', 'transform-stamp', 'smart-objects'] },
  { pattern: /\/features\/canvas-marks\/|^packages\/paint-core\/src\/(?:canvasMarks|gpu\/mark)/, specs: ['canvas-marks', 'perspective', 'session-features', 'shapes', 'text', 'there-and-back', 'transform-stamp'] },
  { pattern: /\/features\/frames\/|\/parts\/frames\./, specs: ['pictures', 'psd-layers', 'session-features'] },
  { pattern: /\/features\/(?:native-shell|pictures)\//, specs: ['pictures'] },
  { pattern: /\/features\/(?:palm-rejection|pen-hover|pressure-calibration|quickshape|symmetry|view-options)\//, specs: ['pen-buttons', 'session-features'] },
  { pattern: /\/features\/(?:layer-thumbnails|layers)\/|\/lego\/(?:layer|parts\/layer)/i, specs: ['lego-vertical-slice', 'psd-layers', 'shape-rows', 'there-and-back', 'tool-edges'] },
  { pattern: /\/features\/gallery\/|\/lego\/SessionSections|^packages\/paint-core\/src\/(?:storedDrawings|runtime\/drawingPicture)/, specs: ['gallery'] },
  { pattern: /\/features\/psd\//, specs: ['psd-layers'] },
  { pattern: /\/features\/(?:gpu-faces|gpu-warmup|ink-trail)\/|\/lego\/GpuFace/, specs: ['gpu-faces'] },
  { pattern: /\/features\/recording\//, specs: ['recording-replay'] },
  { pattern: /\/features\/(?:operators|properties)\//, specs: ['operators', 'saved-value', 'tool-edges'] },
  { pattern: /\/features\/tool-loan\/|\/lego\/legoKeymap/, specs: ['there-and-back', 'tool-edges', 'tool-loan'] },
  { pattern: /\/features\/debug\//, specs: ['blackbox', 'devtools-mcp', 'operators', 'pixel-provenance'] },
  { pattern: /\/features\/(?:developer|performance)\//, specs: ['operators', 'pen-latency'] },
  { pattern: /\/features\/(?:camera|canvas|engine|session)\//, specs: ['fault-injection', 'operators', 'pen-buttons', 'receipts', 'tool-edges', 'tool-loan'] },
  { pattern: /\/features\/(?:drawing-folder|fresh-tab|storage-lock)\/|\/shared\/(?:settings\/|createStoredSettings)/, specs: ['fault-injection', 'gallery', 'settings-persistence'] },

  // Studio's board
  { pattern: /\/lego\/(?:penMenu|PenMenuAnchor|SpawnMenu)/, specs: ['pen-menu', 'tool-loan'] },
  { pattern: /\/lego\/(?:Brush|brush)/, specs: ['brush-panel', 'saved-value', 'ui-language'] },
  { pattern: /\/lego\/(?:boardView\/|board\.|Dots|FloatingGrip|kits|panel|PanelBar|PanelEdges|penMenu|[sS]tretchEdge|section|wallRuns|windows|workspaces)/, specs: ['kept-panels', 'panel-columns', 'panel-groups', 'panel-layout', 'panel-sections', 'panel-tabs'] },
  { pattern: /\/lego\/colorParts/, specs: ['lego-panel-fit'] },
  { pattern: /\/lego\/PartsTray/, specs: ['gallery', 'lego-panel-fit', 'ui-language'] },
  { pattern: /\/lego\/parts\/(?:presets|values)\./, specs: ['lego-vertical-slice', 'retouch-tools', 'saved-value', 'ui-language'] },
  { pattern: /\/lego\/(?:boardView\/|board\.|createBoard|corners|fitParts|grid|layout|legacyTiles|partStorage|windows|workspaces|kits)/, specs: ['lego-panel-fit', 'opener-stroke', 'settings-persistence'] },
  { pattern: /\/lego\/|\/shared\/ui\//, specs: ['lego-vertical-slice', 'opener-stroke', 'ui-language'] },

  // The engine
  { pattern: /^packages\/psd\/|^packages\/paint-core\/src\/(?:psd|writeLargePsd|adjustments|colorTable|layerEffects|effectCoverage)/, specs: ['psd-layers', 'psd-text'] },
  { pattern: /^packages\/paint-core\/(?:src|tests\/fixtures)\/(?:intentLog\/|maskUndo)/, specs: ['recording-replay'] },
  { pattern: /^packages\/paint-core\/src\/fuzz\//, specs: ['gremlin-fuzzer'] },
  { pattern: /^packages\/paint-core\/src\/(?:debug|pixelProvenance|presentedReadback|tileHash)/, specs: ['pixel-provenance', 'recording-replay'] },
  { pattern: /^packages\/paint-core\/src\/(?:drawingFolder|drawingFormat|idbRequest|paintFile|storage|tileCodec|tileCompress|tileStore|runtime\/storageService)/, specs: ['fault-injection', 'gallery', 'lego-vertical-slice', 'psd-layers'] },
  { pattern: /^packages\/paint-core\/src\/(?:carriedLayers|gpu\/carriedState)/, specs: ['select-tool'] },
  { pattern: /^packages\/paint-core\/src\/(?:frame|shiftTiles|imageTiles|runtime\/ioService)/, specs: ['pictures', 'psd-layers', 'session-features'] },
  { pattern: /^packages\/paint-core\/src\/(?:document|layer)/, specs: ['lego-vertical-slice', 'psd-layers', 'session-features', 'tool-edges'] },
  { pattern: /^packages\/paint-core\/src\/(?:operations|protocol|runtime)/, specs: ['fault-injection', 'operators', 'receipts', 'tool-edges'] },
  { pattern: /^packages\/(?:paint-gpu|solid-gpu)\/|^packages\/paint-core\/src\/(?:gpu\/|virtualPages|pageWork)/, specs: ['gpu-faces', 'large-transform', 'lego-vertical-slice', 'pixel-provenance'] },
  { pattern: /^packages\/(?:abr-(?:brush|paint|parser)|brush-preview|chroma)\//, specs: ['brush-panel', 'recording-replay', 'stroke-redraw'] },
  { pattern: /^packages\/paint-core\/src\/(?:brush|composition\/|\w*Stroke|stroke|pressure|leonardo|tabletAxes)/, specs: ['brush-panel', 'recording-replay', 'stroke-redraw'] }
];

const rendering = [
  /^packages\/(?:abr-brush|abr-paint|paint-gpu|solid-gpu)\//,
  /^packages\/paint-core\/src\/(?:gpu|composition|assets)\//,
  /^packages\/paint-core\/src\/(?:adjustments|blend|brush|camera|carriedLayers|canvasMarks|colorTable|document|effectCoverage|frame|layer|lineStrokes|mask|pageWork|pixelProvenance|selectionMask|stroke|symmetry|tile|vector|virtualPages)/,
  /^packages\/paint-core\/src\/(?:runtime\/(?:editService|effectService|strokeLayerService|strokeSketch|strokePrints|strokeRefinement|strokeSources|strokePicture|strokeLines|strokeService|viewportService|paintKernel)|\w*Stroke)/,
  // Edits whose engine half paints.
  /^apps\/studio\/src\/features\/(?:fill|gradient|selection|shapes|trace|transform|local-undo)\/(?:\w*Edit|movedLayers)/,
  /^apps\/studio\/src\/(?:features\/engine\/|shared\/floodFill)/
];
