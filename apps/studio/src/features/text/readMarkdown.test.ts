// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { readMarkdown } from './readMarkdown';

it('writes blocks as they are meant, each look on its own words', () => {
  const { text, spans = [] } = readMarkdown([
    '# Title &amp; *more*', '', 'One line', 'goes on\\', 'and **ends ~~here~~** with `a &amp; b`, [link](https://taper.art) and ![a cat](cat.png).', '', '> said', '', '---', '', '```js', 'if (a) {', '  b();', '}', '```'
  ].join('\n'));
  expect(text).toBe([
    'Title & more', 'One line goes on\nand ends here with a &amp; b, link and a cat.', 'said', '———', 'if (a) {\n  b();\n}'
  ].join('\n\n'));
  expect(spans.map(({ start, end, ...look }) => [text.slice(start, end), look])).toEqual([
    ['Title & ', { weight: 700, scale: 2 }],
    ['more', { weight: 700, scale: 2, italic: true }],
    ['ends ', { weight: 700 }],
    ['here', { weight: 700, strike: true }],
    ['a &amp; b', { font: 'mono' }],
    ['link', { underline: true }],
    ['said', { italic: true }],
    ['if (a) {\n  b();\n}', { font: 'mono' }]
  ]);
});

it('writes lists with their marks and indents what is in them', () => {
  expect(readMarkdown('- one\n- two\n  1. in\n  2. it\n     ```\n     a\n     b\n     ```\n- [x] done\n\nAfter\n\n3. three\n\n   more\n\n4. four').text).toBe(
    '• one\n• two\n    1. in\n    2. it\n        a\n        b\n• [x] done\n\nAfter\n\n3. three\n\n    more\n\n4. four'
  );
});

it('lines up the columns of a table', () => {
  const { text, spans } = readMarkdown('| Name | Price |\n|:-|-:|\n| **Ink** | 5 |\n| Paper | 1000 |');
  expect(text).toBe('Name   Price\nInk        5\nPaper   1000');
  expect(spans).toMatchObject([{ font: 'mono', weight: 700 }, { font: 'mono' }, { font: 'mono' }]);
});
