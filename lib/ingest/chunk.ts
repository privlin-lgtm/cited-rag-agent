import type { Part, Section } from './extract';

export const TARGET_TOKENS = 200;
export const MAX_TOKENS = 300;
export const PARENT_TOKENS = 800;

export type Chunk = { locator: string; content: string; section: string | null; parent: number };

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export const embeddingText = ({ content, section }: Pick<Chunk, 'content' | 'section'>) => (section ? `${section}\n${content}` : content);

const SEPARATORS: [RegExp, string][] = [
  [/(?<=[.!?])\s+/, ' '],
  [/\n/, '\n'],
  [/\s+/, ' '],
];
const isTableRule = (row: string) => {
  const [first, ...rest] = row.trim().replace(/^\|/, '').split('|').map((cell) => cell.trim());
  return rest.length > 0 && /^:?-+:?$/.test(first) && rest.every((cell) => /^:?-*:?$/.test(cell));
};

const split = (text: string, limit: number): string[] => {
  if (estimateTokens(text) <= limit) return [text];
  const found = SEPARATORS.find(([pattern]) => text.split(pattern).filter(Boolean).length > 1);
  if (!found) return text.match(new RegExp(`[\\s\\S]{1,${limit * 4}}`, 'g')) ?? [];
  const [pattern, joiner] = found;
  const out: string[] = [];
  let current = '';
  for (const piece of text.split(pattern).filter(Boolean).flatMap((part) => split(part, limit))) {
    if (current && estimateTokens(current + joiner + piece) > limit) {
      out.push(current);
      current = piece;
    } else current = current ? current + joiner + piece : piece;
  }
  return current ? [...out, current] : out;
};

const splitRows = (rows: string[], limit: number) => {
  const out: string[] = [];
  let current = '';
  for (const row of rows.flatMap((line) => split(line, limit))) {
    if (current && estimateTokens(`${current}\n${row}`) > limit) {
      out.push(current);
      current = row;
    } else current = current ? `${current}\n${row}` : row;
  }
  return current ? [...out, current] : out;
};

type Piece = { text: string; lines: [number, number]; header?: string };

const piecesOf = (text: string, lines: [number, number], section: Section | undefined, header: string | undefined): Piece[] => {
  const rows = text.split('\n');
  const ruled = rows.findIndex((row, i) => i > 0 && isTableRule(row) && rows[i - 1].includes('|'));
  if (estimateTokens(text) <= MAX_TOKENS) return [{ text, lines, header }];
  if (ruled > 0) {
    const head = rows.slice(ruled - 1, ruled + 1).join('\n');
    const limit = Math.max(TARGET_TOKENS - estimateTokens(head), TARGET_TOKENS / 2);
    const [first, ...rest] = splitRows(rows.slice(ruled + 1), limit);
    return [{ text: [...rows.slice(0, ruled + 1), first].join('\n'), lines }, ...rest.map((body) => ({ text: body, lines, header: head }))].flatMap(
      (piece): Piece[] => (estimateTokens(piece.text) <= MAX_TOKENS ? [piece] : split(piece.text, TARGET_TOKENS).map((part) => ({ text: part, lines }))),
    );
  }
  return (section?.header ? splitRows(rows, TARGET_TOKENS) : split(text, TARGET_TOKENS)).map((part) => ({ text: part, lines, header }));
};

const withHeader = (text: string, header: string | undefined) => {
  if (!header || text.split('\n').includes(header.split('\n')[0])) return text;
  const headed = `${header}\n${text}`;
  return estimateTokens(headed) <= MAX_TOKENS ? headed : text;
};

export const chunkParts = (parts: Part[]): Chunk[] => {
  const chunks: Chunk[] = [];
  let parent = -1;
  let parentSize = 0;
  let parentKey: Section | null | undefined;
  for (const { locator, paragraphs } of parts) {
    const printed = new Set(locator ? paragraphs.filter(({ text, section }) => section?.header && text.split('\n').includes(section.header)).map(({ section }) => section) : []);
    let items: Piece[] = [];
    let size = 0;
    let key: Section | null = null;
    const flush = () => {
      if (!items.length) return;
      const content = withHeader(items.map(({ text }) => text).join('\n\n'), items[0].header);
      const tokens = estimateTokens(content);
      if (key !== parentKey || parentSize + tokens > PARENT_TOKENS) {
        parent++;
        parentSize = 0;
        parentKey = key;
      }
      parentSize += tokens;
      chunks.push({ locator: locator ?? `lines ${items[0].lines[0]}–${items[items.length - 1].lines[1]}`, content, section: key?.label ?? null, parent });
      items = [];
      size = 0;
    };
    for (const { text, lines, section } of paragraphs) {
      for (const piece of piecesOf(text, lines, section, printed.has(section) ? section?.header : undefined)) {
        const tokens = estimateTokens(piece.text);
        if (items.length && ((section ?? null) !== key || size + tokens > TARGET_TOKENS || piece.header !== items[0].header)) flush();
        key = section ?? null;
        items.push(piece);
        size += tokens + 1;
      }
    }
    flush();
  }
  return chunks;
};
