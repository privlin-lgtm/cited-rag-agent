import { rawSentences } from './agent/sentences';

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^[\s|:-]+$/;
const LINE_MARKER = /^\s*(?:>\s*)?(?:(?:[-*•]|\d+[.)])\s+)?/;
const HEADING = /^(?:#{1,6}\s.*|\*\*[^*]+[^*.!?]\*\*:?)$/;
const HEADING_WORDS = 12;
const LABEL_WORDS = 6;
const BARE_REPLY = /^\W*(?:yes|no|not exactly|in short|short answer)\W*$/i;

const SOURCE = String.raw`\b(?:documents?|library|passages?|texts?|guides?|corpus)\b`;
const GAP = String.raw`(?:\s+(?!(?:that|says?|states?|means?|requires?|shows?|confirms?|explains?)\b)\S+){0,6}?\s+`;
const TELL = String.raw`(?:say|state|cover|mention|contain|include|address|answer|give|specify|set|define|list|name|explain|settle|describe|provide|tell|discuss|show|have|establish|indicate|compare)s?\b`;
const REPORT = String.raw`(?:answer|say|tell|confirm|find|found|see|compare|guess|estimate|fill|give|provide|describe|use|include|add|cite|draw|drawn|look|search|check|retrieve|retrieved|cover|speculate|help|supply|run|searched|looked|checked)\b`;

const NOT_A_CLAIM = [
  `${SOURCE}${GAP}(?:(?:do|does|did)(?:n't| not)|never)\\s+(?:\\w+ly\\s+)?${TELL}`,
  `${SOURCE}${GAP}(?:has|have|had|contains?|includes?|lists?|returned|covers?|gives?|is|are)\\s+(?:no|nothing|silent)\\b`,
  `\\b(?:nothing|none|no (?:mention|information|reference|passages?|documents?|rule|figure))\\b.{0,60}\\b(?:in|across|of|from) (?:the|this|these|your|any)\\b.{0,20}${SOURCE}`,
  `\\bno (?:documents?|passages?)\\b.{0,30}\\b${TELL}`,
  String.raw`\bnothing I found\b`,
  String.raw`\b(?:library|corpus)\s+(?:only\s+)?(?:covers|is limited to|is about|holds)\b`,
  String.raw`\bonly documents?\b.{0,30}\b(?:library|scope)\b`,
  `\\b(?:is|are|was|were)(?:n't| not) (?:in|part of|(?:covered|mentioned|answered) (?:in|by)|available in|among) (?:the|this|these|your) (?:\\w+ )?(?:${SOURCE}|scope\\b)`,
  String.raw`\bI(?:'ve)? (?:also )?(?:searched|looked|checked|found (?:no|nothing))\b`,
  `\\bI (?:can't|cannot|can only|can|couldn't|could not|could only|won't|will not|didn't|did not|haven't|have not|don't|do not) (?:also )?${REPORT}`,
  String.raw`\bsearch(?:es|ing)?\b.{0,120}\breturned (?:no|nothing)\b`,
  String.raw`^\W*(?:you (?:could|can|might|may) (?:also )?ask|try asking|let me know)\b`,
].map((pattern) => new RegExp(pattern, 'i'));

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

const isClaim = (sentence: string) => {
  const text = sentence.replace(/[*`_]/g, '').replace(/’/g, "'").trim();
  if (!/[\p{L}\p{N}]/u.test(text) || /:$/.test(text) || /\?["'”)\s]*$/.test(text)) return false;
  return !text
    .split(/[,;:]?\s+(?:but|yet|though|although|however|while)\b,?\s+|;\s+/i)
    .every((part) => NOT_A_CLAIM.some((pattern) => pattern.test(part.split(/,\s+(?:and|so)\s+/i)[0])));
};

const sentencesOf = (line: string) => {
  const pieces = rawSentences(line).flatMap((sentence) => {
    const bold = /^(\W*\*\*[^*]+[.!?]["”)]*\*\*\s+)(\S.*)$/s.exec(sentence);
    return bold && words(bold[1]) > LABEL_WORDS ? [bold[1], bold[2]] : [sentence];
  });
  const out: string[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (last !== undefined && (BARE_REPLY.test(last) || last.split('**').length % 2 === 0)) out[out.length - 1] += piece;
    else out.push(piece);
  }
  return out;
};

export const uncitedEnds = (segments: { text: string; refs: number[] }[], cutOff: boolean): number[] => {
  const text = segments.map((segment) => segment.text).join('');
  const cited: [number, number][] = [];
  let at = 0;
  for (const segment of segments) {
    if (segment.refs.length) cited.push([at, at + segment.text.length]);
    at += segment.text.length;
  }
  const isCited = (start: number, end: number) => cited.some(([from, to]) => /[\p{L}\p{N}]/u.test(text.slice(Math.max(start, from), Math.min(end, to))));
  const lines = text.split('\n');
  const ends: number[] = [];
  let start = 0;
  lines.forEach((line, i) => {
    const row = TABLE_ROW.test(line);
    const body = line.replace(LINE_MARKER, '').trim();
    const skip = row ? TABLE_SEPARATOR.test(line) || TABLE_SEPARATOR.test(lines[i + 1] || 'x') : HEADING.test(body) && words(body) <= HEADING_WORDS;
    let from = start;
    for (const sentence of row ? [line] : sentencesOf(line)) {
      const end = from + sentence.trimEnd().length;
      const unfinished = cutOff && !text.slice(end).trim() && !/[.!?|]["'”)*]*$/.test(sentence.trimEnd());
      if (!skip && !unfinished && !isCited(from, end) && (row ? /[\p{L}\p{N}]/u.test(line) : isClaim(sentence))) ends.push(end);
      from += sentence.length;
    }
    start += line.length + 1;
  });
  return ends;
};
