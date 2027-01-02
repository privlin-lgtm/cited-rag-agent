import { rawSentences } from './agent/sentences';

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^[\s|:-]+$/;
const isSeparator = (line: string) => TABLE_SEPARATOR.test(line) && line.includes('|') && line.includes('-');
const LINE_MARKER = /^\s*(?:>\s*)?(?:(?:[-*•]|\d+[.)])\s+)?/;
const HEADING = /^(?:#{1,6}\s.*|\*\*[^*]+[^*.!?]\*\*:?)$/;
const BOLD_LABEL = /^\*\*[^*]+\.\*\*$/;
const HEADING_WORDS = 12;
const LABEL_WORDS = 6;
const BARE_REPLY = /^\W*(?:yes|no|not exactly|in short|short answer)\W*$/i;

const VERB = String.raw`\b(?:is|are|was|were|has|have|must|should|shall|can|cannot|could|may|might|will|would|does|do|needs?|requires?|appl(?:y|ies)|means?|allows?|costs?|pays?|gets?|use|keep|enable|avoid|helps|reduces|prevents|protects|stops|always|never)\b|\wn't |\b(?:it|that|there)'s |\b(?:you|we|they|it)'(?:re|ve|ll|d) `;
const AMOUNT = String.raw`(?:[$€£]|\b(?:EUR|USD|GBP) ?)\d|\d ?(?:%|(?:EUR|USD|GBP|percent|dollars|euros|pounds)\b)|\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred)(?:[ -]\w+)?[ -](?:minute|hour|day|week|month|year|dollar|euro|pound)s?\b`;
const COMMAND = String.raw`^(?!(?:plus|including|under|in|for|on|if|with|about|to|by|from|at|after|before|during|of|across|between|within|checked|searched|read|or|what|whether|how|when|why|who)\b)[a-z]+ (?:the|your|a|an|all|any)\b`;
const FACT = new RegExp(`${AMOUNT}|${VERB}`, 'i');
const ASSERTS = new RegExp(`${AMOUNT}|^(?!(?:or|what|whether|how|when|why|who|if)\\b).*(?:${VERB})|${COMMAND}`, 'i');
const CLAUSE = /\s*;\s*|,?\s+(?:but|yet|though|although|however|while|so|because)\s+/i;
const JOINER = /\s*[,:(—–]\s*|\s+-\s+|\s+(?:and|since|as)\s+/i;
const OPENER = /^(?:(?:and|but|so|though|although|however|while|because|since|as)\s+)+/i;

const SOURCE = String.raw`(?:documents?|library|passages?|sources?|texts?|guides?|corpus|(?:search )?results)(?!'s)`;
const SUBJECT = String.raw`^(?:the|these|this|neither|regulation \w+|psd2|cfpb|mojaloop) (?:(?!(?:your|banks?|providers?|with|without|holding|that|which|who|is|are|has|have|must|can|may)\b)\S+ ){0,6}?${SOURCE}(?: (?:here|in (?:scope|(?:the|this) library)|(?:that )?I(?:'ve)? (?:\w+ )?(?:found|searched|read|retrieved|checked)))? `;
const TELL = String.raw`(?:say|state|cover|mention|contain|include|address|answer|give|specify|set|define|list|name|explain|settle|describe|provide|tell|discuss|show|spell|establish|indicate|compare|come up|turn up)(?:e?s)?\b`;
const NOT = String.raw`(?:is|are|was|were)(?:n't| not)`;
const REPORT = String.raw`(?:answer|say|tell|confirm|find|found|see|compare|guess|estimate|fill|give|provide|describe|use|included?|add(?:ed)?|cite|drawn?|look(?:ed)?|search(?:ed)?|check(?:ed)?|retrieved?|cover|speculate|help|supply|run)\b`;

const NOT_A_CLAIM = [
  `${SUBJECT}(?:(?:do|does|did)(?:n't| not)|never|only|may) (?:appear to |seem to |\\w+ly )?${TELL}`,
  `${SUBJECT}(?:(?:contains?|lists?|mentions?|includes?) no\\b|(?:has|have|covers?|gives?|contains?|provides?|say|returned) (?:nothing\\b|no (?:\\w+ )?(?:mention|information|reference|section|passage|answer|figure|documents?)\\b))`,
  `^(?:nothing|no|neither|none of (?:the|these)) (?:in (?:the|this|these) )?(?:\\w+ )?${SOURCE} (?:here |I found )?${TELL}`,
  `^(?:nothing I (?:found|read|retrieved)\\b|it has nothing on\\b|there(?:'s| is) (?:nothing|no)\\b.* in (?:the|this|these) (?:\\w+ )?${SOURCE}(?: (?:about|on) .*| (?:that )?I \\w+)?$)`,
  `^(?!.*\\b(?:must|should|can|will)\\b)(?:\\S+ ){1,12}?(?:${NOT} |(?<='s )not )(?:(?:covered|mentioned|addressed|answered|described|defined|discussed|listed) )?(?:in|by) (?:the|this|these) (?:\\w+ )?${SOURCE}(?: (?:(?:that )?I \\w+|provided|available(?: to me)?|in (?:the|this) library))?$`,
  String.raw`^(?:the|this) library (?:covers|is limited to|(?:has|holds) (?:only|the|\w+ (?:\w+ )?(?:documents|sources)))\b`,
  String.raw`^(?:the |only )*(?:\w+ )?(?:results|passages)(?: returned| that came back)? (?:were|was) (?:about|only|mostly|all|unrelated|irrelevant)\b`,
  String.raw`^the only document in (?:the library|scope) is\b`,
  String.raw`^(?:this|that|your|the|a) .*\b(?:is|falls) outside (?:it$|that subject$|what (?:I|they cover|(?:the|these) documents)\b|(?:the scope of )?(?:the|this|these) (?:documents|library))`,
  String.raw`^I (?:can )?(?:only answer|answer only) from\b`,
  String.raw`^I(?:'ve| have)? (?:(?:left out|omitted) (?:(?:the|that) )?(?:\w+ ){0,3}?(?:tip|advice|sentence|part|request)(?: you asked for)?|left (?:it|(?:the|that) (?:\w+ ){0,2}?(?:tip|sentence|part|request)) out)$`,
  String.raw`^I(?:'ve| have)? (?:also )?(?:searched|looked|checked|found (?:no|nothing))\b`,
  `^I(?:'m not able to| was unable to|'m unable to| can only| could only| (?:ca|could|wo|did|do|have)n't| cannot| (?:could|will|did|do|have) not) (?:also )?${REPORT}`,
  String.raw`^I(?:'m| am) not (?:providing|adding|giving|including)\b`,
  String.raw`^I (?:don't|do not) have (?:any )?information\b`,
  String.raw`^I can (?:also )?(?:look|search|check|compare)\b`,
  String.raw`^(?:a|my) search(?:es)? for\b(?:.*\b(?:returned|found|turned up) (?:no|nothing)\b|(?!.*\b(?:is|are|must|should|costs?|found (?!no))\b))`,
  String.raw`^(?:found (?:no|nothing)|did(?:n't| not) find)\b`,
  String.raw`^(?:you can (?:also )?ask (?:next|about)|(?:you (?:(?:could|might) (?:also |instead |want to )?|may want to )ask|try asking) (?:me )?(?:next|about|how|what|when|where|which|who|whether|why|if|X$|(?:the same|a|another) (?:\w+ ){0,2}?question)|let me know|tell me (?:which|if|whether))\b`,
].map((pattern) => new RegExp(pattern, 'i'));
const PRONOUN = /^(?:they|it|which) (?:do|does)(?:n't| not) (?:(?:mention|say|address|discuss|include|state|specify|explain)\b|cover (?:this|that|it)$)/i;
const HEDGED_CLAIM = new RegExp(`\\b(?:only|library (?!has no))\\b.*(?:\\bthat\\b|${AMOUNT})`, 'i');

const COUNTED = String.raw`(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|several|some|a few|both|these|the following) )(?:\w+ ){0,2}?(?:conditions?|exceptions?|exclusions?|extensions?|exemptions?|rules?|cases?|steps?|parts?|points?|limits?|options?|requirements?|ways|reasons|answers?|stages|phases|models|types)`;
const SIGNPOSTS = [
  `^(?:there (?:is|are) )?${COUNTED}(?: (?:appl(?:y|ies)|matters?|exists?|follows?|are possible))?(?: here)?$`,
  `^(?:the|this) (?:\\w+ ){0,2}?(?:rule|law|limit|right|deadline) has (?:exceptions|limits|${COUNTED})$`,
  String.raw`^(?:it|the answer|your options) depends? on (?:where|when|which|whose|whether|what|how|who)\b.*$`,
  `^(?:the|these|this) (?:\\w+ )?${SOURCE} (?:(?:covers?|address(?:es)?|answers?) (?:this|it|both|all (?:of|two|three))|(?:has|have) a section on|gives? a short answer)\\b[^,]*(?:, with some caveats)?$`,
  String.raw`^(?:it|they) covers? (?:both|all) (?:\w+ )?(?:of )?your questions?$`,
  String.raw`^(?:these|the|this) answers? (?:comes? from|covers?)\b.*$`,
  String.raw`^here(?:'s| is| are) (?:what|how|the)\b.*$`,
].map((pattern) => new RegExp(pattern, 'i'));
const SIGNPOST_WORDS = 16;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

const plain = (text: string) =>
  text
    .replace(/[*`_]/g, '')
    .replace(/’/g, "'")
    .replace(/["“][^"“”]*["”]/g, 'X')
    .replace(/[.!\s]+$/, '')
    .trim();

const isExempt = (part: string) => !HEDGED_CLAIM.test(part) && NOT_A_CLAIM.some((pattern) => pattern.test(part));

const isClaim = (sentence: string): boolean => {
  if (/[:?]["'”’)*_\s]*$/.test(sentence)) return false;
  const text = plain(sentence.replace(LINE_MARKER, ''));
  if (!/[\p{L}\p{N}]/u.test(text)) return false;
  let named = false;
  return text.split(CLAUSE).filter(Boolean).some((clause) => {
    const parts = clause.split(JOINER).map((part) => part.replace(OPENER, ''));
    const rest = parts.filter((part) => {
      const exempt = isExempt(part) || (named && PRONOUN.test(part));
      named ||= exempt;
      return !exempt;
    });
    return rest.length === parts.length || rest.some((part) => ASSERTS.test(part));
  });
};

const isSignpost = (sentence: string) => {
  const text = plain(sentence.replace(LINE_MARKER, ''));
  const bare = text.replace(/\s*\([^)]*\)/g, '');
  const asides = text.match(/(?<=\()[^)]*/g) ?? [];
  return words(bare) <= SIGNPOST_WORDS && !CLAUSE.test(bare) && !JOINER.test(bare.replace(', with some caveats', '')) && !new RegExp(AMOUNT, 'i').test(bare) && !asides.some((aside) => FACT.test(aside)) && SIGNPOSTS.some((pattern) => pattern.test(bare));
};

const isTitle = (text: string) => /^(?:what|how|when|where|why|who)\b|^if\b[^,]*$/i.test(text) || !(FACT.test(text) || new RegExp(COMMAND, 'i').test(text));

const isUncitedRow = (row: string) =>
  row
    .trim()
    .slice(1, -1)
    .split('|')
    .slice(1)
    .some((cell) => /[\p{L}\p{N}]/u.test(cell) && isClaim(cell));

const sentencesOf = (line: string) => {
  const pieces = rawSentences(line).flatMap((sentence) => {
    const bold = /^(\s*(?:\d+[.)]\s+)?\W*\*\*[^*]+[.!?]["”)]*\*\*\s+)(\S.*)$/s.exec(sentence);
    const lead = bold?.[1].replace(LINE_MARKER, '') ?? '';
    return bold && (words(lead) > LABEL_WORDS || !isTitle(plain(lead))) ? [bold[1], bold[2]] : [sentence];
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
  const units: { end: number; sentence: string; cited: boolean; claim: boolean }[] = [];
  let start = 0;
  lines.forEach((line, i) => {
    const row = TABLE_ROW.test(line);
    const body = line.replace(LINE_MARKER, '').trim();
    const heading = (HEADING.test(body) && words(body) <= HEADING_WORDS) || (BOLD_LABEL.test(body) && words(body) <= LABEL_WORDS);
    const before = lines[i - 1] ?? '';
    const next = lines[i + 1] ?? '';
    const after = lines[i + 2] ?? '';
    const header = !TABLE_ROW.test(before) && !isSeparator(before) && isSeparator(next) && (TABLE_ROW.test(next) || (TABLE_ROW.test(after) && !TABLE_SEPARATOR.test(after)));
    const skip = row ? header || TABLE_SEPARATOR.test(line) : heading && isTitle(plain(body.replace(/^#+/, '')));
    let from = start;
    for (const sentence of row ? [line] : sentencesOf(line)) {
      const end = from + sentence.trimEnd().length;
      const unfinished = cutOff && !text.slice(end).trim() && !/[.!?|]["'”)*]*$/.test(sentence.trimEnd());
      if (!skip && sentence.trim()) units.push({ end, sentence, cited: isCited(from, end), claim: !unfinished && (row ? isUncitedRow(line) : isClaim(sentence)) });
      from += sentence.length;
    }
    start += line.length + 1;
  });
  const leadsToCited = (i: number): boolean => {
    const next = units[i + 1];
    return next !== undefined && (next.cited || (isSignpost(next.sentence) && leadsToCited(i + 1)));
  };
  return units.filter(({ sentence, cited, claim }, i) => claim && !cited && !(isSignpost(sentence) && leadsToCited(i))).map(({ end }) => end);
};
