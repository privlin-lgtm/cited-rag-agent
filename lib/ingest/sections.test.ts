import { describe, expect, it } from 'vitest';
import { headingsOf } from './sections';

const labels = (...pages: string[][]) => headingsOf(pages).map((found) => found.map(({ label }) => label));

describe('headingsOf', () => {
  it('finds articles, chapters, rule numbers and numbered headings, with a title that wraps', () => {
    expect(
      labels(
        ['TITLE IV', 'RIGHTS AND OBLIGATIONS', 'Article 73', 'Liability for unauthorised payments', '1. Member States shall ensure it.'],
        ['§ 1005.33 Procedures for resolving errors.', '(a) An error means any of these.'],
        ['5. Cancellation, refund, and', 'error resolution', '5.1 Cancellation rights', 'Senders have rights.'],
        ['Providers must refund.', 'Procedures for Cancellation and Refund of', 'Remittance Transfers — 12 CFR 1005.34', 'A sender may cancel.'],
      ),
    ).toEqual([
      ['TITLE IV RIGHTS AND OBLIGATIONS', 'Article 73 Liability for unauthorised payments'],
      ['§ 1005.33 Procedures for resolving errors.'],
      ['5.1 Cancellation rights'],
      ['Procedures for Cancellation and Refund of Remittance Transfers — 12 CFR 1005.34'],
    ]);
  });

  it('does not take a cross-reference, a list item, a contents line or a version number for a heading', () => {
    expect(
      labels([
        'result of the refund to the payer. In accordance with',
        'Article 72(1), the burden shall be on the provider.',
        'Article 69.',
        '1. Refunds the amount',
        '1.1 Purpose of this guide ................ 5',
        '4.0 Updated to address revised requirements',
        '2.3 The provider must do all of this:',
      ]),
    ).toEqual([[]]);
  });

  it('never takes a whole paragraph under a heading for its title', () => {
    expect(labels(['Section 3', `The provider ${'must refund the sender '.repeat(20)}.`])).toEqual([['Section 3']]);
  });

  it('follows Roman numerals only in sequence, so a list that starts again at I opens no section', () => {
    expect(labels(['I. Definitions', 'Text.', 'II. Disclosures', 'Text.'], ['I. The omission misleads', 'II. It is material', 'III. Estimates'])).toEqual([['I. Definitions', 'II. Disclosures'], ['III. Estimates']]);
  });
});
