import type { Paragraph, Part, Section } from './extract';

const STRUCTURAL = /^(?:(?:TITLE|CHAPTER|Section|S e c t i o n) (?:[IVXLC]+|\d+)|ANNEX(?: [IVXLC]+)?|Article \d+[a-z]?)$/;
const CAPTIONED = /^(?:Module|Part|Chapter|Appendix|Annex|Schedule|Exhibit) (?:\d{1,3}|[A-Z]|[IVXLC]+)(?::| [–—-]) ?[A-Z]/;
const RULE = /^§ ?\d+\.\d+ [A-Z]/;
const RULE_TITLE = /^[A-Z][^.;:,?]{3,90} [–—] \d+ CFR(?: \d|$)/;
const CFR_PART = /^\d+(?:\.\d+)?(?:\([a-z0-9]+\))*$/;
const SENTENCE_END = /[.;:?!)”"]$/;
const NUMBERED = /^\d{1,2}(?:\.[1-9]\d?){1,3}\.? [A-Z]/;
const TOP_LEVEL = /^\d{1,2}\. [A-Z][^.;:,?]{2,39}$/;
const ROMAN = /^([IVXLC]+)\. [A-Z]/;
const TABLE = /^(?:TABLE|Table) \d+[:.] /;
const DOT_LEADER = /\.{4}/;
const UNFINISHED = /(?:\b(?:and|or|of|for|the|to|in|with)|[—–,-])$/;
const LIST_ITEM = /^(?:\d{1,3}\.|\(|[•●▪-])/;
const MAX_HEADING_LINES = 3;
const MAX_HEADING_CHARS = 120;

const VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
const romanValue = (numeral: string) =>
  [...numeral].reduce((sum, letter, i) => sum + (VALUES[letter] < (VALUES[numeral[i + 1]] ?? 0) ? -VALUES[letter] : VALUES[letter]), 0);

type Kind = 'banner' | 'structural' | 'rule' | 'title' | 'numbered' | 'roman' | 'table';
type Heading = { kind: Kind; at: number; length: number; label: string };

const kindOf = (line: string, firstOnPage: boolean, romans: number): Kind | null => {
  if (line.length > MAX_HEADING_CHARS || DOT_LEADER.test(line)) return null;
  if (STRUCTURAL.test(line)) return 'structural';
  if (RULE.test(line) || CAPTIONED.test(line)) return 'rule';
  if (TABLE.test(line)) return 'table';
  if (/[;:,]$/.test(line)) return null;
  if (NUMBERED.test(line) || (firstOnPage && TOP_LEVEL.test(line))) return 'numbered';
  const roman = ROMAN.exec(line);
  if (roman) return romanValue(roman[1]) === romans + 1 ? 'roman' : null;
  return RULE_TITLE.test(line) ? 'title' : null;
};

const continues = (kind: Kind, line: string, next: string, taken: number) => {
  if (/CFR$/.test(line)) return CFR_PART.test(next);
  if (LIST_ITEM.test(next)) return false;
  if (kind === 'structural') return taken === 1 || /^[a-z]/.test(next);
  if (kind === 'table') return next === next.toUpperCase() && /[A-Z]{2}/.test(next);
  return /^[a-z]/.test(next) || UNFINISHED.test(line);
};

const titleStart = (lines: string[], at: number, free: number) => {
  for (let start = at - 1; start >= Math.max(free, at - 2, 1); start--) {
    if (!/^[A-Z]/.test(lines[start]) || SENTENCE_END.test(lines[start])) return at;
    if (start === free || SENTENCE_END.test(lines[start - 1])) return start;
  }
  return at;
};

export const headingsOf = (pages: string[][]): Heading[][] => {
  let romans = 0;
  return pages.map((lines) => {
    const found: Heading[] = [];
    const repeated = lines.length > 1 && lines[0] === lines[1] && /^[A-Z][A-Za-z ]{2,59}$/.test(lines[0]);
    if (repeated) found.push({ kind: 'banner', at: 0, length: 2, label: lines[0] });
    let free = repeated ? 2 : 0;
    for (let i = free; i < lines.length; i++) {
      const kind = kindOf(lines[i], i === 0, romans);
      if (!kind) continue;
      const at = kind === 'title' ? titleStart(lines, i, free) : i;
      let length = i - at + 1;
      while (length < MAX_HEADING_LINES && lines[at + length] && lines[at + length].length <= MAX_HEADING_CHARS) {
        const [line, next] = [lines[at + length - 1], lines[at + length]];
        const nextKind = kindOf(next, false, romans);
        if (!continues(kind, line, next, length) || (nextKind && !(nextKind === 'title' && UNFINISHED.test(line)))) break;
        length++;
      }
      if (kind === 'title' && /CFR$/.test(lines[at + length - 1])) continue;
      if (kind === 'roman') romans++;
      found.push({ kind, at, length, label: lines.slice(at, at + length).join(' ') });
      free = at + length;
      i = free - 1;
    }
    return found;
  });
};

export const withSections = (parts: Part[], headings: Heading[][]): Part[] => {
  let section: Section | undefined;
  let named = '';
  let bare = false;
  return parts.map((part, i) => {
    const starts = new Map(headings[i].map((heading) => [heading.at + 1, heading]));
    return {
      ...part,
      paragraphs: part.paragraphs.map((paragraph): Paragraph => {
        const heading = starts.get(paragraph.lines[0]);
        const lines = paragraph.text.split('\n');
        if (heading?.kind === 'table') {
          section = { label: named ? `${named} › ${heading.label}` : heading.label, header: lines[heading.length] };
          bare = false;
        } else if (heading) {
          named = heading.label;
          if (section && bare) section.label = named;
          else section = { label: named };
          bare = lines.length === heading.length;
        } else bare = false;
        return section ? { ...paragraph, section } : paragraph;
      }),
    };
  });
};
