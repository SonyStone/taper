import { lexer, type Token, type Tokens } from 'marked';
import type { TextContent } from './createText';

type Look = Omit<NonNullable<TextContent['spans']>[number], 'start' | 'end'>;

/**
 * Markdown as the text it means: headings larger and bold, emphasis, code and tables in letters of one width, and lists
 * with their marks. Pictures show as their description, links as their words, and HTML as it is written.
 */
export function readMarkdown(source: string): TextContent {
  let text = '';
  const spans: NonNullable<TextContent['spans']> = [];

  blocks(lexer(source), {}, '');
  return { text, spans };

  function write(piece: string, look: Look) {
    const start = text.length;
    text += piece;
    if (piece && Object.keys(look).length) {
      spans.push({ start, end: text.length, ...look });
    }
  }

  /** Writes blocks one under the other, `apart` by an empty line, with `indent` before every line but the first. */
  function blocks(tokens: readonly Token[], look: Look, indent: string, apart = true) {
    let first = true;
    for (const token of tokens as Tokens.Generic[]) {
      if (token.type === 'space' || token.type === 'def') {
        continue;
      }

      if (!first) {
        write(`${apart ? '\n' : ''}\n${indent}`, {});
      }

      first = false;
      block(token, look, indent);
    }
  }

  function block(token: Token, look: Look, indent: string) {
    switch (token.type) {
      case 'heading': {
        const { depth, tokens } = token as Tokens.Heading;
        inline(tokens, { ...look, weight: 700, scale: headingScales[depth - 1]! });
        break;
      }
      case 'blockquote':
        blocks((token as Tokens.Blockquote).tokens, { ...look, italic: true }, indent);
        break;
      case 'list': {
        const { items, ordered, start, loose } = token as Tokens.List;
        for (const [index, item] of items.entries()) {
          const mark = ordered ? `${Number(start) + index}. ` : '• ';
          write(`${index ? `${loose ? '\n' : ''}\n${indent}` : ''}${mark}`, look);
          // The box of a task stands before the text it is for, and only in a tight list as a block of its own.
          const [first, ...rest] = item.tokens;
          const boxed = first?.type === 'checkbox';
          if (boxed) {
            inline([first], look);
          }

          blocks(boxed ? rest : item.tokens, look, `${indent}${' '.repeat(listIndent)}`, loose);
        }

        break;
      }
      case 'code':
        write((token as Tokens.Code).text.replaceAll('\n', `\n${indent}`), { ...look, font: 'mono' });
        break;
      case 'table':
        table(token as Tokens.Table, look, indent);
        break;
      case 'hr':
        write('———', look);
        break;
      case 'html':
        write(token.raw.trim().replaceAll('\n', `\n${indent}`), look);
        break;
      default:
        inline((token as Tokens.Paragraph).tokens ?? [token], look, indent);
    }
  }

  function inline(tokens: readonly Token[], look: Look, indent = '') {
    for (const token of tokens as Tokens.Generic[]) {
      switch (token.type) {
        case 'strong':
          inline(token.tokens!, { ...look, weight: 700 }, indent);
          break;
        case 'em':
          inline(token.tokens!, { ...look, italic: true }, indent);
          break;
        case 'del':
          inline(token.tokens!, { ...look, strike: true }, indent);
          break;
        case 'link':
          inline(token.tokens!, { ...look, underline: true }, indent);
          break;
        case 'codespan':
          write(token.text as string, { ...look, font: 'mono' });
          break;
        case 'br':
          write(`\n${indent}`, look);
          break;
        case 'checkbox':
          write(token.checked ? '[x] ' : '[ ] ', look);
          break;
        case 'escape':
          write(token.text as string, look);
          break;
        case 'text':
          // A line that only ends in the source goes on.
          write(withoutReferences(token.text as string).replace(/ *\n */g, ' '), look);
          break;
        default:
          write((token.text as string | undefined) ?? token.raw, look);
      }
    }
  }

  function table({ header, rows, align }: Tokens.Table, look: Look, indent: string) {
    const cells = [header, ...rows].map((row) => row.map((cell) => plain(cell.tokens)));
    const widths = header.map((_, column) => Math.max(...cells.map((row) => row[column]?.length ?? 0)));
    for (const [index, row] of cells.entries()) {
      const line = row.map((cell, column) => {
        const room = widths[column]! - cell.length;
        const before = align[column] === 'right' ? room : align[column] === 'center' ? Math.floor(room / 2) : 0;
        return ' '.repeat(before) + cell + ' '.repeat(room - before);
      }).join('  ').trimEnd();
      write(index ? `\n${indent}` : '', look);
      write(line, { ...look, font: 'mono', ...(index ? {} : { weight: 700 }) });
    }
  }
}

/** How much larger than the text headings are, from the first level to the sixth. */
const headingScales = [2, 1.5, 1.25, 1.1, 1, 1];
const listIndent = 4;

/** What `tokens` say, without their look. */
function plain(tokens: readonly Token[]): string {
  return (tokens as Tokens.Generic[]).map((token) => (
    token.tokens ? plain(token.tokens) : token.type === 'text' ? withoutReferences(token.text as string) : ((token.text as string | undefined) ?? ' ')
  )).join('');
}

/** `text` with the characters that references such as `&amp;` stand for. */
function withoutReferences(text: string): string {
  return text.replace(/&(?:#\d+|#x[\da-f]+|\w+);/gi, (reference) => (
    new DOMParser().parseFromString(reference, 'text/html').documentElement.textContent
  ));
}
