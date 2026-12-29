import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import type { Camera, ViewSize } from '../camera';
import type { CanvasMark, CanvasMarks, LabelMark, PictureMark } from '../canvasMarks';
import {
  areaFloats, markInstances, maxStrokeSteps, pointFloats, strokeError, strokeFloats, strokeSteps, type MarkRun
} from './markInstances';

/**
 * Draws the editor's marks over a presented view, through the camera of that very frame; see `CanvasMark`. Curves are
 * bent in the vertex shader, so a mark is uploaded once and no camera changes what is uploaded, only names are drawn
 * again for a view of another density.
 */
export function createMarksOverlay(root: TgpuRoot, format: GPUTextureFormat) {
  const { device } = root;
  const target = {
    format,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
    }
  } as const;
  const pipelines = {
    stroke: root.createRenderPipeline({
      attribs: strokeLayout.attrib, vertex: strokeVertex, fragment: strokeFragment, targets: target,
      primitive: { topology: 'triangle-strip' }
    }),
    point: root.createRenderPipeline({
      attribs: pointLayout.attrib, vertex: pointVertex, fragment: pointFragment, targets: target,
      primitive: { topology: 'triangle-strip' }
    }),
    area: root.createRenderPipeline({ attribs: areaLayout.attrib, vertex: areaVertex, fragment: areaFragment, targets: target }),
    texture: root.createRenderPipeline({
      attribs: textureLayout.attrib, vertex: textureVertex, fragment: textureFragment, targets: target,
      primitive: { topology: 'triangle-strip' }
    })
  };
  const samplers = {
    label: root.createSampler({ minFilter: 'linear', magFilter: 'linear' }),
    picture: root.createSampler({ minFilter: 'nearest', magFilter: 'nearest' })
  };
  const uniform = root.createBuffer(marksUniform).$usage('uniform');
  const group = root.createBindGroup(marksLayout, { view: uniform });
  const parts = new Map<string, ReturnType<typeof createPart>>();

  return {
    /** Replaces what one part of the editor draws. */
    set({ part, order, marks }: CanvasMarks) {
      parts.get(part)?.destroy();
      parts.delete(part);
      if (marks.length) {
        parts.set(part, createPart(order, marks));
      }
    },

    /** Encodes the marks over `view`, `width` × `height` backing pixels for a `size` of CSS pixels showing `camera`. */
    render(encoder: GPUCommandEncoder, view: GPUTextureView, camera: Camera, size: ViewSize, width: number, height: number) {
      if (!parts.size) {
        return;
      }

      const density = width / size.width;
      uniform.write({
        size: d.vec2f(size.width, size.height),
        camera: d.vec2f(camera.x, camera.y),
        zoom: camera.zoom,
        density,
        turn: d.vec2f(Math.cos(camera.angle), Math.sin(camera.angle)),
        mirror: camera.mirrored ? -1 : 1
      });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }] });
      for (const part of [...parts.values()].sort((a, b) => a.order - b.order)) {
        part.draw(pass, camera.zoom, density);
      }

      pass.end();
    },

    /** Bytes of the uploaded marks, their names and pictures. */
    bytes: () => [...parts.values()].reduce((sum, part) => sum + part.bytes(), 0),

    destroy() {
      for (const part of parts.values()) {
        part.destroy();
      }

      parts.clear();
      uniform.destroy();
    }
  };

  function createPart(order: number, marks: readonly CanvasMark[]) {
    const { strokes, points, areas, textures, runs } = markInstances(marks);
    const stroke = strokes.length ? root.createBuffer(strokeLayout.schemaForCount(strokes.length / strokeFloats)).$usage('vertex') : undefined;
    const point = points.length ? root.createBuffer(pointLayout.schemaForCount(points.length / pointFloats)).$usage('vertex') : undefined;
    const area = areas.length ? root.createBuffer(areaLayout.schemaForCount(areas.length / areaFloats)).$usage('vertex') : undefined;
    for (const [buffer, data] of [[stroke, strokes], [point, points], [area, areas]] as const) {
      if (buffer) {
        device.queue.writeBuffer(root.unwrap(buffer), 0, data);
      }
    }

    /** By their place among the textures; a name is drawn at the density of the view that shows it. */
    const placed: ReturnType<typeof createTextured>[] = [];
    const draws = {
      stroke: (pass: GPURenderPassEncoder, { first, count, bend }: MarkRun, zoom: number) =>
        pipelines.stroke.with(pass).with(group).with(strokeLayout, stroke!).draw((strokeSteps(bend, zoom) + 1) * 2, count, 0, first),
      point: (pass: GPURenderPassEncoder, { first, count }: MarkRun) =>
        pipelines.point.with(pass).with(group).with(pointLayout, point!).draw(4, count, 0, first),
      area: (pass: GPURenderPassEncoder, { first, count }: MarkRun) =>
        pipelines.area.with(pass).with(group).with(areaLayout, area!).draw(count, 1, first),
      texture(pass: GPURenderPassEncoder, { first }: MarkRun, _zoom: number, density: number) {
        const mark = textures[first]!;
        let shown = placed[first];
        if (!shown || (mark.kind === 'label' && shown.density !== density)) {
          shown?.destroy();
          shown = createTextured(mark, density);
          placed[first] = shown;
        }

        pipelines.texture.with(pass).with(group).with(shown.group).with(textureLayout, shown.instance).draw(4, 1);
      }
    };

    return {
      order,
      draw(pass: GPURenderPassEncoder, zoom: number, density: number) {
        for (const run of runs) {
          draws[run.kind](pass, run, zoom, density);
        }
      },
      bytes: () => strokes.byteLength + points.byteLength + areas.byteLength + placed.reduce((sum, { bytes }) => sum + bytes, 0),
      destroy() {
        stroke?.destroy();
        point?.destroy();
        area?.destroy();
        placed.forEach((shown) => shown.destroy());
      }
    };
  }

  function createTextured(mark: LabelMark | PictureMark, density: number) {
    const image = mark.kind === 'label' ? drawnLabel(mark, density) : undefined;
    const [width, height] = mark.kind === 'label' ? [image!.width, image!.height] : [mark.width, mark.height];
    const texture = root.createTexture({ size: [width, height], format: 'rgba8unorm' }).$usage('sampled', 'render');
    const destination = { texture: root.unwrap(texture), premultipliedAlpha: true };
    if (mark.kind === 'label') {
      device.queue.copyExternalImageToTexture({ source: image! }, destination, [width, height]);
    } else {
      device.queue.writeTexture({ texture: destination.texture }, premultiplied(mark.pixels), { bytesPerRow: width * 4 }, [width, height]);
    }

    const instance = root.createBuffer(textureLayout.schemaForCount(1)).$usage('vertex');
    const [ox, oy] = mark.kind === 'label' ? (mark.offset ?? [0, 0]) : [0, 0];
    device.queue.writeBuffer(root.unwrap(instance), 0, new Float32Array(
      mark.kind === 'label'
        ? [...mark.at, 0, 0, ox - labelPadding, oy - image!.above, width / density, height / density]
        : [mark.rect.left, mark.rect.top, mark.rect.width, mark.rect.height, 0, 0, 0, 0]
    ));
    return {
      density,
      instance,
      group: root.createBindGroup(textureGroupLayout, { image: texture.createView(d.texture2d(d.f32)), sampler: samplers[mark.kind] }),
      bytes: width * height * 4,
      destroy() {
        texture.destroy();
        instance.destroy();
      }
    };
  }
}

/** The text of a label in backing pixels, and how many CSS pixels of it are above the line it stands on. */
function drawnLabel({ text, color, box, bold, size = 12 }: LabelMark, density: number) {
  const canvas = new OffscreenCanvas(1, 1);
  const font = `${bold ? 600 : 400} ${size * density}px Arial, sans-serif`;
  const measured = canvas.getContext('2d')!;
  measured.font = font;
  const { width, fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = measured.measureText(text);
  const padding = labelPadding * density;
  canvas.width = Math.ceil(width + padding * 2);
  canvas.height = Math.ceil(ascent + descent + padding);
  // Sizing a canvas resets its context.
  const context = canvas.getContext('2d')!;
  if (box) {
    context.fillStyle = box;
    context.beginPath();
    context.roundRect(0, 0, canvas.width, canvas.height, padding);
    context.fill();
  }

  context.font = font;
  context.fillStyle = color;
  context.fillText(text, padding, ascent + padding / 2);
  return Object.assign(canvas, { above: ascent / density + labelPadding / 2 });
}

/** CSS pixels between a text and the sides of its box. */
const labelPadding = 4;

function premultiplied(pixels: Uint8Array) {
  const result = new Uint8Array(pixels.length);
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3]!;
    result.set([(pixels[at]! * alpha) / 255, (pixels[at + 1]! * alpha) / 255, (pixels[at + 2]! * alpha) / 255, alpha], at);
  }

  return result;
}

const marksUniform = d.struct({
  size: d.vec2f,
  camera: d.vec2f,
  /** Cosine and sine of the camera's angle. */
  turn: d.vec2f,
  zoom: d.f32,
  /** Backing pixels per CSS pixel. */
  density: d.f32,
  mirror: d.f32
});
const marksLayout = tgpu.bindGroupLayout({ view: { uniform: marksUniform } });

/** A length along the axes of the drawing, turned as the view is. */
const turned = tgpu.fn([d.vec2f], d.vec2f)((length) => {
  'use gpu';
  const turn = marksLayout.$.view.turn;
  const x = length.x * marksLayout.$.view.mirror;
  return d.vec2f(x * turn.x - length.y * turn.y, x * turn.y + length.y * turn.x);
});

/** `worldToScreen` in CSS pixels. */
const onScreen = tgpu.fn([d.vec2f], d.vec2f)((point) => {
  'use gpu';
  const view = marksLayout.$.view;
  return std.add(std.mul(turned(std.sub(point, view.camera)), view.zoom), std.mul(view.size, 0.5));
});

const clipped = tgpu.fn([d.vec2f], d.vec4f)((screen) => {
  'use gpu';
  const size = marksLayout.$.view.size;
  return d.vec4f((screen.x / size.x) * 2 - 1, 1 - (screen.y / size.y) * 2, 0, 1);
});

/** The direction from `from` to `to`, or `otherwise` where they are the same point. */
const direction = tgpu.fn([d.vec2f, d.vec2f, d.vec2f], d.vec2f)((from, to, otherwise) => {
  'use gpu';
  const line = std.sub(to, from);
  const length = std.length(line);
  if (length < 1e-4) {
    return d.vec2f(otherwise);
  }

  return std.div(line, length);
});

const strokeInstance = d.struct({
  ends: d.vec4f,
  controls: d.vec4f,
  /** Points that say where the line comes from and goes to; the ends themselves where it is not joined. */
  neighbors: d.vec4f,
  color: d.vec4f,
  /** Width, dash and gap in CSS pixels, and the document pixels the line has run before this instance. */
  look: d.vec4f,
  /** CSS pixels the far end is away from its point, along the axes of the drawing. */
  offset: d.vec4f
});
const strokeLayout = tgpu.vertexLayout(d.arrayOf(strokeInstance), 'instance');

export const strokeVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, ends: d.vec4f, controls: d.vec4f, neighbors: d.vec4f, color: d.vec4f, look: d.vec4f, offset: d.vec4f },
  out: {
    position: d.builtin.position,
    across: d.f32,
    along: d.f32,
    color: d.interpolate('flat', d.vec4f),
    look: d.interpolate('flat', d.vec4f)
  }
})((input) => {
  'use gpu';
  const zoom = marksLayout.$.view.zoom;
  const density = marksLayout.$.view.density;
  const a = onScreen(input.ends.xy);
  const b = onScreen(input.controls.xy);
  const c = onScreen(input.controls.zw);
  const e = std.add(onScreen(input.ends.zw), turned(input.offset.xy));
  const bend = std.max(
    std.length(std.add(std.sub(a, std.mul(b, 2)), c)),
    std.length(std.add(std.sub(b, std.mul(c, 2)), e))
  );
  // Vertices past the pieces this curve needs fall on its end. A stem has its bend in CSS pixels, but is straight.
  const straight = std.any(std.ne(input.offset.xy, d.vec2f(0)));
  const steps = std.select(std.clamp(std.ceil(std.sqrt((0.75 * bend) / strokeError)), 1, maxStrokeSteps), d.f32(1), straight);
  const t = std.min(1, d.f32(input.index >> 1) / steps);
  const side = d.f32(input.index & 1) * 2 - 1;
  const u = 1 - t;
  let point = std.add(
    std.add(std.mul(a, u * u * u), std.mul(b, 3 * u * u * t)),
    std.add(std.mul(c, 3 * u * t * t), std.mul(e, t * t * t))
  );
  const chord = direction(a, e, d.vec2f(1, 0));
  const leaving = direction(a, b, direction(a, c, chord));
  const arriving = direction(c, e, direction(b, e, chord));
  const slope = std.add(
    std.add(std.mul(std.sub(b, a), u * u), std.mul(std.sub(c, b), 2 * u * t)),
    std.mul(std.sub(e, c), t * t)
  );
  let tangent = direction(d.vec2f(0), slope, chord);
  let next = d.vec2f(tangent);
  if (straight) {
    point = std.mix(a, e, t);
    tangent = d.vec2f(chord);
    next = d.vec2f(chord);
  } else if (t <= 0) {
    tangent = direction(onScreen(input.neighbors.xy), a, leaving);
    next = d.vec2f(leaving);
  } else if (t >= 1) {
    tangent = d.vec2f(arriving);
    next = direction(e, onScreen(input.neighbors.zw), arriving);
  }

  // Both lines of a joint end on the line halfway between them; a sharp one is cut off at twice the width.
  const middle = direction(d.vec2f(0), std.add(tangent, next), tangent);
  const reach = 1 / std.max(0.5, std.dot(middle, next));
  const across = side * (input.look.x / 2 + 1 / density);
  const corner = std.add(point, std.mul(d.vec2f(-middle.y, middle.x), across * reach));
  return {
    position: clipped(corner),
    across,
    along: input.look.w * zoom + std.distance(a, e) * t,
    color: input.color,
    look: input.look
  };
});

export const strokeFragment = tgpu.fragmentFn({
  in: { across: d.f32, along: d.f32, color: d.interpolate('flat', d.vec4f), look: d.interpolate('flat', d.vec4f) },
  out: d.vec4f
})((input) => {
  'use gpu';
  const density = marksLayout.$.view.density;
  let alpha = std.saturate((input.look.x / 2 - std.abs(input.across)) * density + 0.5);
  const on = input.look.y;
  if (on > 0) {
    const period = on + input.look.z;
    const at = input.along - std.floor(input.along / period) * period;
    // From the nearest end of the dash, or of the next one.
    const inside = std.max(on / 2 - std.abs(at - on / 2), on / 2 - std.abs(at - period - on / 2));
    alpha *= std.saturate(inside * density + 0.5);
  }

  return std.mul(input.color, alpha);
});

const pointInstance = d.struct({
  /** The point, and CSS pixels the mark is away from it along the axes of the drawing. */
  at: d.vec4f,
  fill: d.vec4f,
  color: d.vec4f,
  /** Left, top, right and bottom in CSS pixels the mark is kept within. */
  within: d.vec4f,
  /** Size and line width in CSS pixels, and the shape's place in `pointShapes`. */
  look: d.vec4f
});
const pointLayout = tgpu.vertexLayout(d.arrayOf(pointInstance), 'instance');

export const pointVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, at: d.vec4f, fill: d.vec4f, color: d.vec4f, within: d.vec4f, look: d.vec4f },
  out: {
    position: d.builtin.position,
    local: d.vec2f,
    fill: d.interpolate('flat', d.vec4f),
    color: d.interpolate('flat', d.vec4f),
    look: d.interpolate('flat', d.vec4f)
  }
})((input) => {
  'use gpu';
  const density = marksLayout.$.view.density;
  const placed = std.clamp(onScreen(input.at.xy), input.within.xy, input.within.zw);
  const corner = d.vec2f(d.f32(input.index & 1) * 2 - 1, d.f32(input.index >> 1) * 2 - 1);
  const local = std.mul(corner, input.look.x / 2 + 1 / density);
  return {
    position: clipped(std.add(std.add(placed, turned(input.at.zw)), local)),
    local, fill: input.fill, color: input.color, look: input.look
  };
});

export const pointFragment = tgpu.fragmentFn({
  in: {
    local: d.vec2f,
    fill: d.interpolate('flat', d.vec4f),
    color: d.interpolate('flat', d.vec4f),
    look: d.interpolate('flat', d.vec4f)
  },
  out: d.vec4f
})((input) => {
  'use gpu';
  const density = marksLayout.$.view.density;
  const radius = input.look.x / 2;
  const line = input.look.y;
  const shape = d.i32(input.look.z);
  const at = std.abs(input.local);
  // CSS pixels inside the outline, less than nothing outside of it.
  let inside = radius - std.length(input.local);
  if (shape === 1) {
    inside = radius - std.max(at.x, at.y);
  } else if (shape === 2) {
    inside = (radius - at.x - at.y) * 0.7071;
  } else if (shape === 3) {
    // Points up, as high as it is wide: the lower side, and the two that lean by half of its width.
    inside = std.min(radius - input.local.y, (radius + input.local.y - at.x * 2) * 0.4472);
  }

  const cross = std.min(line / 2 - std.min(at.x, at.y), radius - std.max(at.x, at.y));
  const filled = std.saturate(inside * density + 0.5);
  let edge = std.saturate((line - inside) * density + 0.5) * filled;
  if (shape === 4) {
    edge = std.saturate(cross * density + 0.5);
  } else if (shape === 5) {
    // The cross of a target leaves room to its circle.
    const small = std.min(line / 2 - std.min(at.x, at.y), radius * 0.55 - std.max(at.x, at.y));
    edge = std.max(edge, std.saturate(small * density + 0.5));
  }

  const under = std.mul(input.fill, std.select(filled, d.f32(0), shape === 4));
  const over = std.mul(input.color, edge);
  return std.add(over, std.mul(under, 1 - over.w));
});

const areaVertexData = d.struct({ at: d.vec4f, color: d.vec4f });
const areaLayout = tgpu.vertexLayout(d.arrayOf(areaVertexData), 'vertex');

export const areaVertex = tgpu.vertexFn({
  in: { at: d.vec4f, color: d.vec4f },
  out: { position: d.builtin.position, color: d.interpolate('flat', d.vec4f) }
})((input) => {
  'use gpu';
  return { position: clipped(onScreen(input.at.xy)), color: input.color };
});

export const areaFragment = tgpu.fragmentFn({ in: { color: d.interpolate('flat', d.vec4f) }, out: d.vec4f })((input) => {
  'use gpu';
  return input.color;
});

const textureInstance = d.struct({
  /** Where it is on the drawing and how large, in document pixels. */
  place: d.vec4f,
  /** The same along the screen in CSS pixels, added to it. */
  screen: d.vec4f
});
const textureLayout = tgpu.vertexLayout(d.arrayOf(textureInstance), 'instance');
const textureGroupLayout = tgpu.bindGroupLayout({ image: { texture: d.texture2d(d.f32) }, sampler: { sampler: 'filtering' } });

export const textureVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, place: d.vec4f, screen: d.vec4f },
  out: { position: d.builtin.position, uv: d.vec2f }
})((input) => {
  'use gpu';
  const uv = d.vec2f(d.f32(input.index & 1), d.f32(input.index >> 1));
  const point = onScreen(std.add(input.place.xy, std.mul(uv, input.place.zw)));
  return { position: clipped(std.add(point, std.add(input.screen.xy, std.mul(uv, input.screen.zw)))), uv };
});

export const textureFragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })((input) => {
  'use gpu';
  return std.textureSample(textureGroupLayout.$.image, textureGroupLayout.$.sampler, input.uv);
});
