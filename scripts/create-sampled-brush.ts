import { writeFile } from 'node:fs/promises';
import { createAbr, degrees, percent, pixels, writeAbr } from '../packages/abr-parser/src/js/abr-js-runtime';
import { Writer } from '../packages/abr-parser/src/js/binary';
import { readContainer, snapshot, writeContainer } from '../packages/abr-parser/src/js/container';
import { brushBindings } from '../packages/abr-parser/src/js/document';
import { identifier, idText, unicode } from '../packages/abr-parser/src/js/wire';

// The public writer creates computed tips only. Use the low-level container
// writer for this test fixture so no external brush or preset is required.
const size = 24;
const id = 'taper-diamond';
const file = readContainer(
  writeAbr(
    createAbr([
      {
        name: 'Diamond 24',
        tip: {
          kind: 'computed',
          diameter: pixels(size),
          hardness: percent(100),
          roundness: percent(100),
          angle: degrees(0),
          spacing: percent(20),
          spacingEnabled: true
        }
      }
    ])
  )
);
const [brush] = brushBindings(snapshot(file));
const tip = brush!.object.entries.find(({ key }) => idText(key) === 'Brsh')!.value;
if (!('Object' in tip)) {
  throw new Error('Expected a brush tip descriptor');
}

tip.Object.class.id = identifier('sampledBrush');
tip.Object.entries = tip.Object.entries.filter(({ key }) => idText(key) !== 'Hrdn');
tip.Object.entries.push({ key: identifier('sampledData'), value: { Text: unicode(id) } });
file.sections[brush!.section]!.changed = true;
file.sections.find(({ key }) => key === 'samp')!.payload = diamondMask();
await writeFile(new URL('../tests/fixtures/Diamond.abr', import.meta.url), writeContainer(file));

/** Layout 2, a single raw 8-bit coverage plane in the VMAL brush mask slot (55). */
function diamondMask() {
  const bounds = new Writer();
  for (const value of [0, 0, size, size]) {
    bounds.u32(value);
  }

  const channel = new Writer();
  channel.u32(8);
  channel.bytes(bounds.finish());
  channel.u16(8);
  channel.u8(0);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.abs(x - center) + Math.abs(y - center);
      channel.u8(distance <= center ? 255 : 0);
    }
  }

  const planes = new Writer();
  planes.bytes(bounds.finish());
  planes.u32(56);
  planes.bytes(new Uint8Array(55 * 4));
  planes.u32(1);
  planes.blob(channel.finish());
  planes.bytes(new Uint8Array(8));

  const sample = new Writer();
  sample.u8(id.length);
  sample.text(id);
  sample.u16(1);
  sample.u16(0);
  sample.u32(3);
  sample.blob(planes.finish());
  const record = new Writer();
  const data = sample.finish();
  record.blob(data);
  record.bytes(new Uint8Array((4 - (data.length % 4)) % 4));
  return record.finish();
}
