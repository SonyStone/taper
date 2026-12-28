import { expect, it } from 'vitest';
import { prepareDocument } from './abrPresetDocument';
import { brushKind } from './brushKind';
import { retouchPresets } from './retouchPresets';

it('ships Smudge, Blur, Sharpen and the Mixer brush as the documents they resolve to', async () => {
  expect(retouchPresets.map(({ settings }) => brushKind(settings))).toEqual(['smudge', 'blur', 'sharpen', 'mixer']);
  for (const { id, builtIn, abrDocument, ...preset } of retouchPresets) {
    expect(builtIn).toBe(true);
    // Whoever edits the brush and takes the edit back resolves the document again, and must get the same brush.
    const resolved = (await prepareDocument(abrDocument!, new Map())).preset;
    expect({ ...resolved, id }).toEqual({ ...preset, abrDocument, id });
  }
});
