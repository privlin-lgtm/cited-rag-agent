import { describe, expect, it } from 'vitest';
import { uncitedEnds } from './uncited';

const uncited = (segments: [string, boolean?][], cutOff = false) => {
  const text = segments.map(([part]) => part).join('');
  return uncitedEnds(segments.map(([part, cited]) => ({ text: part, refs: cited ? [0] : [] })), cutOff).map((end) => text.slice(0, end));
};
const flagged = (text: string) => uncited([[text]]).length;

describe('uncitedEnds', () => {
  it.each([
    'Use strong, unique passwords with multi-factor authentication.',
    'The fee is $5.',
    '- Refunds take 10 days',
    '**Always use a strong password.**',
    'The documents confirm that a refund is not available after 30 minutes.',
    'The documents say a provider does not state its fees up front.',
    "The documents don't cover this, but you should use multi-factor authentication.",
    "The documents don't cover this; use multi-factor authentication.",
    'I recommend multi-factor authentication.',
    'No refund is available after 30 minutes.',
    'A provider must refund within three business days, and I found no exception.',
    '| PSD2 | 13 months |',
  ])('marks %s', (text) => {
    expect(uncited([[text]])).toEqual([text]);
  });

  it.each([
    '## Cancellation rules',
    '**EU (PSD2, Article 73)**',
    '1. **Fee disclosure rules**',
    '---',
    'What the documents do say (Regulation E, Subpart B):',
    'What remedies must a provider give under 12 CFR 1005.33(c)(2)?',
    'You could ask next: "What remedies must a provider give?"',
    'You could ask about the refund deadline in PSD2.',
    'The documents do not cover this.',
    'The documents don’t set an exact dollar fine, and I found no fixed penalty.',
    'The library has no PSD3 document, so I can only describe the PSD2 side.',
    'What I can\'t answer: nothing in the library covers PSD3.',
    'I searched for cancellation, refund and time limits and found nothing on the topic.',
    "I won't guess at the differences from outside knowledge.",
    "The official commentary that might settle this isn't in the library.",
    'The library covers cross-border payments, not geography.',
    'The passages I found don\'t give the timeout values, but I can look them up.',
    '| Rule | Limit |\n|---|---|',
  ])('does not mark %s', (text) => {
    expect(flagged(text)).toBe(0);
  });

  it('counts a sentence as cited when any part of it is in a cited block', () => {
    expect(uncited([['A provider must '], ['refund the fees', true], [' within three days. Use a password.']])).toEqual(['A provider must refund the fees within three days. Use a password.']);
  });

  it('does not count a sentence as cited because the block beside it touches only its spaces or its full stop', () => {
    expect(uncited([['Use a password'], ['. ', true], ['Keep it safe.']])).toEqual(['Use a password.', 'Use a password. Keep it safe.']);
  });

  it('takes a short bold label and a bare yes or no with the sentence after it', () => {
    expect(uncited([['**Refund.** '], ['The provider refunds the fees.', true]])).toEqual([]);
    expect(uncited([['Yes. '], ['The provider refunds the fees.', true]])).toEqual([]);
    expect(uncited([['**Refund.** The provider refunds the fees.']])).toEqual(['**Refund.** The provider refunds the fees.']);
  });

  it('does not take a whole bold sentence with the cited sentence after it', () => {
    expect(uncited([['**Always use a strong password with two factors.** '], ['The fee is $5.', true]])).toEqual(['**Always use a strong password with two factors.**']);
  });

  it('never ends a mark inside a bold span', () => {
    expect(uncited([['**Use a password. Keep it safe.** Lock the door.']]).every((text) => text.split('**').length % 2 === 1)).toBe(true);
  });

  it('leaves the unfinished last sentence of a cut-off answer alone, and marks the finished ones', () => {
    expect(uncited([['The fee is $5. These turn the']], true)).toEqual(['The fee is $5.']);
    expect(uncited([['The fee is $5. These turn the']])).toHaveLength(2);
  });
});
