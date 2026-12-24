import { rawSentences } from './agent/sentences';

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^[\s|:-]+$/;
const LINE_MARKER = /^\s*(?:>\s*)?(?:(?:[-*•]|\d+[.)])\s+)?/;
const HEADING = /^(?:#{1,6}\s.*|\*\*[^*]+[^*.!?]\*\*:?)$/;
const BOLD_LABEL = /^\*\*[^*]+\.\*\*$/;
const HEADING_WORDS = 12;
const LABEL_WORDS = 6;
const BARE_REPLY = /^\W*(?:yes|no|not exactly|in short|short answer)\W*$/i;

const FINITE =
  /\b(?:is|are|was|were|has|have|must|should|shall|can|could|may|might|will|would|does|do|needs?|requires?|appl(?:y|ies)|means?|allows?|costs?|pays?|gets?|use|keep|enable|avoid|always|never)\b/i;
const CONTRACTION = /\b(?:cannot|can't|won't|(?:is|are|was|were|has|have|must|should|could|would|does|do)n't|(?:it|that|there|he|she)'s|(?:you|we|they|it|that|there)'(?:re|ve|ll|d))\b/i;
const ACTS = /\b(?:stops?|blocks?|reduces?|prevents?|protects?|helps?)\b/i;
const TIP = /\S\s+(?:(?:stops|blocks)\s+(?!(?:and|or|on|under|for|in(?! most\b)|of)(?![\w-]))\S|(?:reduces|prevents|protects|helps)\b)|\ws\s+(?:stop(?!\s+payments?\W*$|\s+payment\s+orders?\b)|block|reduce|prevent|protect|help)\b/i;
const ASIDE = /^(?:(?:and|or)\s+)?(?:or|what|whether|how|when|why|who)\b/i;
const QUANTITY = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred)(?: \w+)? (?:minutes?|hours?|days?|weeks?|months?|years?|dollars?|euros?|percent)\b|(?:[$€£%]|\b(?:EUR|USD|GBP|CHF))\s?\d|\d\s?(?:%|(?:EUR|USD|GBP|CHF|dollars?|euros?|pounds?|cents?|percent)\b)|\b(?:takes?|within|after|in|about) an? (?:minute|hour|day|week|month|year)\b|\bthe (?:next|same|following) (?:business |working |banking )?(?:day|week|month)\b|\bnext (?:week|month)\b|\bovernight\b(?!\s+\w)|\b(?:in|within) (?:minutes|hours|days|weeks)\b|\b(?:within (?:the|a few|several)|(?:in|takes?) (?:a few|several)) (?:minute|hour|day|week|month)s?\b|\b\d+\s?h\b|\b\d+(?:[ -]\w+)?[ -](?:minutes?|hours?|days?|weeks?|months?|years?)\b/i;
const COMMAND = /^(?!(?:checked|searched|plus|including|under|in|for|on|if|with|about|to|by|from|at|after|before|during|of|across|between|within)\b)[a-z]+ (?:the|your|a|an|all|any)\b/i;
const ONLY = /\bonly\b/i;
const VERB = String.raw`\b(?:is|are|was|were|has|have|must|should|can|cannot|can't|won't|may|will|do|does|(?:is|are|was|were|has|have|must|should|do|does)n't|(?:it|that|there|he|she)'s|(?:you|we|they|it|that|there)'(?:re|ve|ll|d))\b`;
const CLAUSE = new RegExp(String.raw`[,;]?\s+(?:but|yet|though|although|however|while|so|because|since(?!\s+this answer comes from\b)|(?<=\bsuch\s+)as(?=\s+.*(?:${VERB}|\b(?:within|after|every)\s.*(?:${QUANTITY.source})))|(?<!\b(?:as far|such)\s+)as(?=\s+(?!far\b|well\s+as\b|such(?:[,;]|$)).*(?:${QUANTITY.source}|${VERB})))\s+|\s*;\s*`, 'i');
const SUBORDINATE = /^(?:although|though|while|because|since|as)\s+(?!you\b|it\b)/i;
const PHRASE = /\s*[,(—–]\s*|:\s+|\s+-\s+|\s+and\s+(?!(?:regulation\s+\S+|read\s+the(?:\s+\w+)?)\s+documents?\b)/i;
const CONJUNCTION = /^(?:(?:and|so|but|yet|though|although|however|while)\b,?\s+|(?:because|since|as)\s+(?!you\b|it\b))+/i;

const SOURCE = String.raw`(?:documents?|library|passages?|sources?|texts?|guides?|corpus|(?:search )?results)(?!'s)`;
const SUBJECT = String.raw`^(?:(?:the|these|those|this|neither)\s+(?:(?:remaining|following|existing|matching)\s+)?(?:(?!(?:your|\w+ing|that|which|who|says?|states?|is|are|has|have|must|can|may|means?)\b)\S+\s+){0,6}?${SOURCE})(?:\s+(?:here|in scope|in (?:the|this) library|(?:that\s+)?I(?:'ve)?\s+(?:\w+\s+)?(?:found|searched|read|retrieved|checked)))?\s+`;
const TELL = String.raw`(?:say|state|cover|mention|contain|include|address|answer|give|specify|set|define|formally define|list|name|explain|settle|describe|provide|tell|discuss|show|spell|establish|indicate|compare)(?:e?s)?\b`;
const LEAD = String.raw`^(?:(?:if|since|because)\s+(?:you|it)\b.*?\s)?`;
const REPORT = String.raw`(?:answer|say|tell|confirm|find|found|see|compare|guess|estimate|fill|give|provide|describe|use|include|add|cite|draw|drawn|look|search|check|retrieve|retrieved|cover|speculate|help|supply|run|searched|looked|checked)\b`;
const TOPIC = String.raw`(?:mention|information|reference|matches|section|passage|answer|figure|text|documents?)`;

const EMPTY_SEARCH = /^(?:a|my|the) search(?:es)?\b(?!.*\b(?:is|are|must|should|use)\b).*\b(?:returned|found) (?:nothing|no \w+)$/i;

const NOT_A_CLAIM = [
  `${SUBJECT}(?:(?:do|does|did)(?:n't| not)|never)\\s+(?:appear to\\s+|seem to\\s+|\\w+ly\\s+)?${TELL}`,
  `${SUBJECT}only ${TELL}`,
  `${SUBJECT}may (?:also )?${TELL}`,
  `${SUBJECT}(?:contains?|lists?|mentions?|includes?|gives?) no\\b(?! (?:\\w+ )?(?:rights?|obligations?|dut(?:y|ies)|liability|refunds?)\\b(?! (?:deadline|period|policy|rule|limit|process|amount|timeline)s?\\b))`,
  String.raw`^nothing I (?:found|read|retrieved)\b`,
  String.raw`^the only documents? in (?:the library|scope) (?:is|are)\b`,
  String.raw`^(?:it|which) (?:doesn't|does not) (?:(?:mention|say|address|discuss)\b|cover (?:this|that|it)$)`,
  String.raw`^it has nothing (?:on|about)\b`,
  `^.{1,60}(?:\\b(?:is|are|was|were)(?:n't| not)|'s not) (?:covered|mentioned|addressed|answered|described|defined|discussed|listed) (?:in|by) (?:the|this|these) (?:\\w+ )?${SOURCE}\\b(?:\\s+(?:documents?|(?:that )?I (?:have )?\\w+(?: access to)?|provided|available(?: to me)?|in scope|by name|here|at all|either|directly|explicitly|in detail|in (?:the|this) library))*$`,
  `^neither ${SOURCE}\\s+${TELL}`,
  `${SUBJECT}(?:has|have|contains?|includes?|lists?|returned|covers?|gives?)\\s+(?:nothing\\b|no (?:\\w+ )?${TOPIC})`,
  String.raw`^(?:the|this)\s+library\s+(?:(?:has|holds)(?!.*\b(?:that|which|must|requires?|should|rules?|liable|responsible|\w+ing)\b)|contains no|only (?:covers|has|contains)|covers|is limited to)\b`,
  `^(?:nothing|none of (?:the|these) ${SOURCE}) (?:I found )?(?:in (?:the|this|these) (?:\\w+ )?${SOURCE}\\s+)?${TELL}`,
  `^there(?:'s| is) (?:nothing|no ${TOPIC})\\b.* in (?:the|this|these) (?:\\w+ )?${SOURCE}`,
  `^no ${SOURCE} (?:here |I found |in the library )?${TELL}`,
  `^(?:it\\s|(?:this|that)\\s(?:\\w+\\s){0,2}|(?:the|a|an)\\s.*\\b)(?:is|are|was|were)(?:n't| not) in (?:the|this|these) (?:\\w+ )?${SOURCE}\\b(?: I \\w+)?$`,
  String.raw`^(?:this|that|your|the|a)\s.*\bis outside (?:it$|that subject\b|what I\b|(?:the scope of )?(?:the|this|these) (?:documents|library)\b)`,
  String.raw`^(?:the )?(?:only )?(?:\w+ )?(?:results|passages)(?: returned| that came back)? (?:were|was) (?:about|only|mostly|all|unrelated|irrelevant)\b`,
  String.raw`${LEAD}I (?:only answer|(?:can )?answer only|(?:can )?answer questions only) from\b`,
  String.raw`${LEAD}I(?:'ve| have)? (?:(?:left out|omitted) (?:it|(?:(?:the|that|this|any) )?(?:\w+ ){0,3}?(?:tip|advice|sentence|part|request)(?: you asked for)?)|left (?:it|(?:the|that|this) (?:\w+ ){0,3}?(?:tip|advice|sentence|part|request)) out)$`,
  String.raw`${LEAD}I(?:'ve| have)? (?:also )?(?:searched|looked|checked|found (?:no|nothing))\b`,
  `${LEAD}I(?:'m not able to| am not able to|'m unable to| was unable to| can't| cannot| can only| couldn't| could not| could only| won't| will not| didn't| did not| haven't| have not| don't| do not) (?:also )?${REPORT}`,
  String.raw`${LEAD}I (?:don't|do not) have (?:any )?information\b`,
  String.raw`${LEAD}I can (?:also )?(?:look|search|check|compare)\b`,
  String.raw`^(?:a|my) search(?:es)?\b(?!.*\b(?:is|are|must|should|use)\b).*\b(?:returned|found) (?:no|nothing)\b`,
  String.raw`^(?:and\s+)?found (?:no|nothing)\b`,
  String.raw`^(?:you (?:could|can|might) (?:also )?ask (?:next|about)|try asking about|let me know|tell me (?:which|if|whether))\b`,
].map((pattern) => new RegExp(pattern, 'i'));
const NAMES_SOURCE = new RegExp(`\\b${SOURCE}\\b`, 'i');
const SEARCHED = /\bI(?:'ve| have)? (?:also )?(?:searched|checked|looked (?:at|in|through)) (?!for\b|if\b|whether\b|how\b|what\b|when\b)(?!.*\bfor\b)/i;
const NAMES_DOCUMENTS = new RegExp(`\\b(?:documents|passages|sources|texts|guides|results)\\b(?!'s)|^I (?:can't|cannot) answer (?:this|that|it)$`, 'i');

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
    .replace(/X(?:,? (?:and |or )?X)+/g, 'X')
    .trim();

const states = (text: string) => FINITE.test(text) || TIP.test(text) || (CONTRACTION.test(text.replace(/\b(?:that|who|which)\s.*$/i, '')) && !/^\W*if\b[^,]*$/i.test(text));

const isClaim = (sentence: string, before = ''): boolean => {
  if (/:\W*$/.test(sentence) || /\?["'”’)*_\s]*$/.test(sentence)) return false;
  const text = plain(sentence.replace(LINE_MARKER, '')).replace(/[.!]+$/, '');
  if (!/[\p{L}\p{N}]/u.test(text)) return false;
  const label = /^[^.:]{1,60}[.:]\s+/.exec(text)?.[0] ?? '';
  const body = label && (!(states(label) || CONTRACTION.test(label)) || /^what\b/i.test(label)) ? text.slice(label.length) : text;
  let documentsNamed = false;
  let sourceNamed = SEARCHED.test(plain(before));
  const isExempt = (phrase: string) => {
    if (QUANTITY.test(phrase) && /^they\b|\blibrary (?:has|holds)\b|\b(?:usual|standard|normal|typical)\b/i.test(phrase)) return false;
    if (ONLY.test(phrase) && (QUANTITY.test(phrase) || /\S\s+that\b/i.test(phrase))) return false;
    if (!sourceNamed && /^(?:it|which) (?:doesn't|does not)\b/i.test(phrase)) return false;
    const part = documentsNamed ? phrase.replace(/^they\b/i, 'the documents') : phrase;
    return NOT_A_CLAIM.some((pattern) => pattern.test(part));
  };
  const asserts = (part: string) => QUANTITY.test(part) || (!ASIDE.test(part) && (FINITE.test(part) || CONTRACTION.test(part) || ACTS.test(part) || COMMAND.test(part)));
  return (SUBORDINATE.test(body) ? body.split(/,\s+/) : [body])
    .flatMap((part) => part.split(CLAUSE))
    .filter((clause) => clause.trim() && !EMPTY_SEARCH.test(clause.trim()))
    .some((clause) => {
      const phrases = clause.split(PHRASE).map((phrase) => phrase.replace(CONJUNCTION, '')).filter(Boolean);
      const about = /^(?:if|since) (?:you|it)\b/i.test(phrases[0] ?? '');
      const exempt = phrases.map((phrase) => {
        const isIt = isExempt(phrase);
        documentsNamed ||= isIt && NAMES_DOCUMENTS.test(phrase);
        sourceNamed ||= isIt && ((NAMES_SOURCE.test(phrase) && !/\bsearched\b.*\bfor\b/i.test(phrase)) || SEARCHED.test(phrase));
        return isIt;
      });
      return !exempt.includes(true) || phrases.some((phrase, i) => !exempt[i] && !(i === 0 && about) && asserts(phrase));
    });
};

const isSignpost = (sentence: string) => {
  const full = plain(sentence.replace(LINE_MARKER, '')).replace(/[.!]+$/, '');
  const asides = full.match(/\([^)]*\)/g) ?? [];
  const text = full.replace(/\s*\([^)]*\)/g, '');
  return !asides.some((aside) => QUANTITY.test(aside) || FINITE.test(aside) || CONTRACTION.test(aside) || ACTS.test(aside)) && words(text) <= SIGNPOST_WORDS && !QUANTITY.test(text) && !/[,;—–]|\b(?:and|or|but|so|since|because|that|if)\b/i.test(text.replace(', with some caveats', '')) && SIGNPOSTS.some((pattern) => pattern.test(text));
};

const isTitle = (text: string) => /^(?:what|how|when|where|why|who)\b/i.test(text) || !(states(text) || QUANTITY.test(text) || COMMAND.test(text));

const isUncitedRow = (row: string) =>
  row
    .trim()
    .slice(1, -1)
    .split('|')
    .slice(1)
    .some((cell) => /[\p{L}\p{N}]/u.test(cell) && isClaim(cell));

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
  const units: { end: number; sentence: string; cited: boolean; claim: boolean }[] = [];
  let start = 0;
  lines.forEach((line, i) => {
    const row = TABLE_ROW.test(line);
    const body = line.replace(LINE_MARKER, '').trim();
    const heading = (HEADING.test(body) && words(body) <= HEADING_WORDS) || (BOLD_LABEL.test(body) && words(body) <= LABEL_WORDS);
    const skip = row ? TABLE_SEPARATOR.test(line) || TABLE_SEPARATOR.test(lines[i + 1] || 'x') : heading && isTitle(plain(body.replace(/^#+/, '')));
    let from = start;
    for (const sentence of row ? [line] : sentencesOf(line)) {
      const end = from + sentence.trimEnd().length;
      const before = units.length && !units[units.length - 1].claim ? units[units.length - 1].sentence : '';
      const unfinished = cutOff && !text.slice(end).trim() && !/[.!?|]["'”)*]*$/.test(sentence.trimEnd());
      if (!skip && sentence.trim()) units.push({ end, sentence, cited: isCited(from, end), claim: !unfinished && (row ? isUncitedRow(line) : isClaim(sentence, before)) });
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
