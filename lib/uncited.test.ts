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
    "They don't provide refunds after 30 minutes.",
    'They only cover losses above $50.',
    'The guide only sets a 30-minute cancellation window.',
    'I can only confirm that a provider must refund within three business days.',
    "The documents don't cover this, and when a card is stolen the bank must refund within 10 days.",
    "The documents don't cover this, plus banks must refund within 10 days.",
    "The documents don't cover this, for example banks must refund you.",
    "The documents don't give a deadline, usually sixty days.",
    'The library only covers US law, and EU law gives thirteen months.',
    "Credit cards are not covered by the guide's $50 cap.",
    "Business accounts are not covered by the guide's refund rule.",
    'I only answer from these documents, but use strong passwords.',
    'I answer only from these documents, so use strong passwords.',
    'I only answer from these documents: use strong passwords.',
    "I've left out the security tip, which is to use strong passwords.",
    "I've left out the tip to use strong passwords.",
    "The documents don't cover this and banks must keep documents for five years.",
    'I found nothing on this and banks must check documents within 10 days.',
    'The library has a rule that providers must refund within 10 days.',
    'The library holds that a provider must refund you.',
    "I can't tell which banks take part, but they don't provide refunds after 30 minutes.",
    "I couldn't find the banks' fees, but they don't give refunds after 30 minutes.",
    'The only document in scope requires banks to refund you immediately.',
    'The recipient bank holding incomplete documents does not provide a refund.',
    "The library has a rule giving consumers 60 days to report errors.",
    "The library holds providers liable for losses above $50.",
    "The library holds providers liable for late refunds.",
    "The library has a CFPB guide saying refunds are due in three days.",
    "The library has a rule under which providers are liable for late refunds.",
    "The library has the 60-day limit.",
    "I've left out the EU rule requiring refunds within 10 days.",
    "I've omitted the $50 cap on losses.",
    "I've left out wire transfers since they are exempt from the rule.",
    "I left out gift cards as they are not refundable.",
    "I omitted fees where providers must refund them.",
    "I left out the exemption for providers handling under 500 transfers.",
    "I left out the usual refund deadline of ten business days.",
    "The documents don't cover wire transfers since they are exempt from the rule.",
    "I can't give a refund time as each bank must set its own.",
    "I found nothing on wire transfers since they are exempt from the rule.",
    "The guide gives no right to cancel after pickup.",
    "I can't find this in the library, but they don't provide refunds after pickup.",
    "I've left out the security tip (multi-factor authentication stops most attacks).",
    "I can't confirm this as PSD2 has its own rule.",
    "I can't answer this as Regulation E does not apply to business accounts.",
    "I can't tell you the fee as remittance providers must disclose it.",
    "I can't answer as your bank is not liable.",
    "The documents don't cover this as there is no EU rule on it.",
    "I can't say as you are not a consumer under the rule.",
    "The documents don't cover gift cards, and banks don't refund them.",
    "The documents don't cover gift cards, which aren't refundable.",
    "The documents don't cover this and the bank isn't liable.",
    "The documents don't cover cash, and it cannot be recovered.",
    "The issuing bank without documents does not provide a refund.",
    "The guide gives no refund after pickup.",
    "The documents don't cover this, and it's free.",
    "The documents don't cover this, and they're refundable.",
    "I couldn't find this, and there's no EU rule.",
    "The documents don't cover this as it's exempt.",
    "I can't confirm this as such transfers are not protected.",
    "I can't answer this as well-known scams are excluded.",
    "Multi-factor authentication stops most attacks: the documents don't cover it.",
    "**Multi-factor authentication stops most attacks**",
    "The documents don't cover merchants, and they don't provide refunds after 14 days.",
    "The documents don't cover merchants, but they don't provide refunds after 14 days.",
    "A transfer that's not mentioned in this guide must be refunded.",
    "A transfer that is not mentioned in this guide must be refunded.",
    "The documents don't cover this, and PSD2 caps losses at EUR 50.",
    "The documents don't cover this, and banks charge 25 dollars.",
    "**Multi-factor authentication stops most attacks.**",
    "**Chip cards reduce fraud.** The documents don't cover it.",
    "The bank isn't liable: the documents don't cover it.",
    "**Refunds aren't available**",
    'This tip that passwords must be changed monthly is not in the documents.',
    "Transfers that are not covered by this guide cannot be refunded.",
    "A payment that is not listed in the document requires written consent.",
    "A payment that isn't mentioned in the library documents must be refunded.",
    "It doesn't cover this.",
    'Try asking your bank to reverse the payment.',
    'You can ask your bank for a refund within 60 days.',
    'You can ask why your claim was denied within 30 days.',
    'You may ask how the bank reached its decision within 60 days of the denial.',
    'Try asking your bank for a refund within 60 days.',
    "I'm not providing one, but banks must refund fraud within a day.",
    "Regulation E limits your liability for unauthorised transfers, and it doesn't cover this.",
    "Your bank offers insurance, which doesn't cover this.",
    "Banks won't refund payments that you approve: the documents don't cover it.",
    "**Banks don't refund transfers that you've authorised**",
    "**That's not refundable**",
    "Encryption helps: the documents don't cover it.",
    "I can't confirm this as PSD2 limits liability to EUR 50.",
    "That's not refundable: the documents don't cover exceptions.",
    "If it's a scam, the bank won't refund you: the documents don't cover it.",
    "Banks that don't comply aren't liable: the documents don't cover it.",
    "A transfer that isn't mentioned in this guide won't be refunded.",
    "**Alerts stop payment fraud.** The documents don't cover this.",
    "I can't confirm this as refunds take ten days.",
    "The documents don't cover other routes such as a chargeback that you must file within 120 days.",
    "The documents don't cover other protections such as your right to a refund within 60 days.",
    "**If you're scammed, the bank must refund you**",
    "The documents don't cover this, and banks charge fifty dollars.",
    "A search for a missing transfer is free.",
    'The results were a 40% drop in fraud.',
    'The provider says the document does not state its fees.',
    'A search of the account is required before the bank says it found nothing.',
    'No refund is available after 30 minutes.',
    'A provider must refund within three business days, and I found no exception.',
    '| PSD2 | 13 months |',
    'You can ask your bank for a full refund up to 13 months after the debit.',
    'You may ask for a refund within eight weeks.',
    'Transfers under $15 are not in the scope of Regulation E.',
    'A disclosure document never includes recipient bank fees.',
    'The document has no expiry date.',
    'No document has to include the exchange rate.',
    'None of the fees in the guide are refundable.',
    'Nothing in the passages changes the 30-minute limit.',
    'In the CFPB guide a provider has no duty to disclose taxes.',
    'As the text makes clear, senders have no right to cancel after 30 minutes.',
    'I can confirm that a provider must refund within three days.',
    "The documents don't cover this, use multi-factor authentication.",
    "The documents don't cover this and you should use multi-factor authentication.",
    'Because the documents do not cover this, use multi-factor authentication.',
    "The documents don't cover this — generally the fine is EUR 20 million.",
    "The documents don't specify a fine (it is usually up to $5,000 per day).",
    "I can't find the fine, and it is usually $5,000 per day.",
    'I searched the library and the deadline is 30 minutes.',
    'The library covers PSD2, which requires two factors for every payment.',
    '**Use strong unique passwords everywhere**',
    '## Refunds must be paid in three days',
    '**Report the loss within two business days**',
    '**Refund deadline: 60 days**',
    "The documents don't cover this, so contact your bank immediately.",
    "The documents don't address this directly, but multi-factor authentication reduces account takeover.",
    "The documents don't say how long, though most banks take a while.",
    "The documents don't cover that; report the loss to your bank.",
    "The documents don't cover this and banks typically charge $25.",
    "The documents don't mention storage, so encrypt card data with AES-256.",
    "The guide doesn't set a deadline because Regulation E sets one.",
    "The guide doesn't set a limit, only a 30-minute cancellation window.",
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
    "| PSD2 | The documents don't cover this |",
    "The library doesn't appear to cover this.",
    "The search results don't mention this.",
    "The passages don't say when a refund is due, how much it is, or who must pay it.",
    "I can only answer from these documents, so I can't add a general security tip.",
    'I answer only from these documents.',
    "I only answer from these documents, so I've left out the security tip.",
    'Neither document addresses this.',
    'This question is outside the scope of the documents.',
    "I'm not able to answer that from the documents.",
    'My searches for "PSD3" and "instant payments" found nothing relevant.',
    "**Short answer:** The documents don't say.",
    '## How the lookup is done',
    "That topic isn't covered in the documents.",
    'PSD3 is not mentioned in the documents.',
    'The Mojaloop documents contain no error-resolution deadlines.',
    "The Mojaloop Settlement Basic Concepts document doesn't say how long a sender has to cancel.",
    'The only document in the library is PSD2, and it has nothing on Mojaloop.',
    'The PSD2 passages that came back were about liability, not party lookup.',
    'The CFPB and Regulation E documents in the library may cover the cancellation period.',
    'A search for "aggregate" in the rule text, the compliance guide and the examination procedures returned nothing.',
    'I was unable to find this in the documents.',
    "However, the documents don't say who pays.",
    'I searched for PSD3 rules and checked the document list.',
    "The remaining documents don't cover this.",
    "The following passages don't mention PSD3.",
    "The library has no document that covers this.",
    "I searched the library and read the documents.",
    "The documents don't include general cybersecurity advice, so I've left that sentence out.",
    "I can't answer that since it isn't covered in the documents.",
    "The documents don't say how long, as the guide doesn't set a deadline.",
    "I can't answer as the documents don't cover it.",
    "I didn't look at PSD2 for a comparable rule, since this answer comes from the US rule.",
    "## Stop payments",
    "**Stop payment orders**",
    "## Help with errors",
    "**Stop payments:** The documents don't say.",
    "The documents contain no refund deadline.",
    "The documents mention no liability limit.",
    "I've left out the security tip you asked for.",
    "I've left out general cybersecurity advice.",
    "I've left out the security tip since it isn't in the documents.",
    "The documents don't cover this, and they don't mention fees.",
    "I can't answer this, as it's not covered in the documents.",
    "## If you've lost your card",
    "## If there's an error",
    "I searched the CFPB guide, which doesn't mention Zelle.",
    "I searched the library, and it doesn't cover this.",
    "This tip is not in the documents.",
    "That number isn't in the documents I searched.",
    "Transfer fees are not covered in the library documents.",
    "That information isn't in the documents.",
    "This question is not in the guide.",
    "## Payment blocks and holds",
    "## Previous stop payments",
    "I checked Regulation E, but it doesn't address Zelle.",
    "I searched PSD2, which doesn't mention Zelle.",
    "The documents don't cover other rules such as 12 CFR 1026.",
    "Zelle isn't mentioned in the documents provided.",
    "Zelle isn't mentioned in the documents available to me.",
    "Zelle is not mentioned in the documents that I searched.",
    "Zelle isn't mentioned in the documents in this library.",
    "## Same day ACH",
    "## Overnight transfers",
    "I searched for wire transfers, overnight payments and refunds.",
    "Payment blocks and holds: the documents don't cover them.",
    "Fees for stop payments: the documents don't list any.",
    'There is no information in the documents about mortgage rates.',
    'Try asking how long a sender has to cancel a remittance transfer.',
    "The documents don't mention refunds, fees, or the deadline.",
    "The documents don't say how long it takes, what the fee is, or who pays it.",
    "There is no mention of Zelle in the documents I searched.",
    "The passages I've found don't cover this.",
    "The documents that I searched don't cover this.",
    "The documents don't include general cybersecurity advice, so I've left that part out.",
    'The library has the CFPB guide, the Regulation E text and PSD2.',
    "**Security tip:** I can only answer from these documents, and the part of your question asking for an uncited security tip falls outside what they cover, so I'm not providing one.",
    "I can only answer from the documents in this library, so I haven't added the uncited general cybersecurity advice.",
    'Regulation E and the other documents did not come up for this term.',
    'Try asking who is liable for an unauthorised transfer.',
    'Try asking the same question about remittance transfers.',
    'Try asking me about the cancellation window.',
    'You could ask how long a sender has to cancel.',
    'You could ask “How long does a sender have to cancel?”.',
    'Instead, you might ask who is liable for an unauthorised transfer.',
    'Try asking “How long does a sender have to cancel?”.',
    'The documents provide no information on this.',
    'My search for what a transfer costs found nothing.',
    'The documents contain nothing about Zelle.',
    "I can't answer this, because they don't include the text of 12 CFR 1005.11.",
  ])('does not mark %s', (text) => {
    expect(flagged(text)).toBe(0);
  });

  it.each([
    'Two conditions apply.',
    'There is one extension.',
    'The rule has exceptions.',
    'It depends on where your account is.',
    "The documents cover this under the EU's PSD2 (Directive (EU) 2015/2366).",
    'The document has a section on Rule 1005.99 (labeled A, B and C).',
  ])('takes "%s" as a lead-in only when the next sentence is cited', (lead) => {
    expect(uncited([[`${lead} `], ['The provider refunds the fees.', true]])).toEqual([]);
    expect(uncited([[`${lead}\n\n- `], ['The provider refunds the fees.', true]])).toEqual([]);
    expect(uncited([[`${lead} Use a password. `], ['The provider refunds the fees.', true]])[0]).toBe(lead);
    expect(uncited([[lead]])).toEqual([lead]);
  });

  it.each([
    'For general security, use strong, unique passwords with multi-factor authentication and keep your software up to date.',
    'Three conditions apply (you must report within 60 days).',
    'It depends on where your account is (US banks must refund within 10 days).',
    'The rule has exceptions (transfers under $15 are excluded).',
    'Use strong passwords.',
    'Fees are waived.',
    'The limit is 30 days.',
    'Two fees apply.',
    'The rule has a limit of 30 days.',
    'It depends on where your account is, but most banks refund you.',
    'It depends on whether you were negligent and the bank always pays first.',
    'The documents cover both and the EU rule is stricter.',
    'The answer comes from Regulation E and applies to every bank.',
  ])('still marks "%s" before a cited sentence', (text) => {
    expect(uncited([[`${text} `], ['The provider refunds the fees.', true]])).toEqual([text]);
  });

  it.each([
    "The documents don't cover the UCC. It doesn't address consumer transfers.",
    "I checked whether your bank is liable. It doesn't cover this.",
    "I searched the library for your bank's policy. It doesn't mention scams.",
  ])('takes "it" as a document only after a search of a named one: %s', (text) => {
    expect(uncited([[text]])).toEqual([text]);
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
    expect(uncited([["**That's refundable.** The documents don't cover it."]])).toEqual(["**That's refundable.**"]);
    expect(uncited([['**Never share your PIN.** '], ['The fee is $5.', true]])).toEqual(['**Never share your PIN.**']);
    expect(uncited([['1. **Cancel within 30 minutes.** '], ['The fee is $5.', true]])).toEqual(['1. **Cancel within 30 minutes.**']);
    expect(uncited([['2) **Call your bank immediately.** '], ['The fee is $5.', true]])).toEqual(['2) **Call your bank immediately.**']);
    expect(uncited([['- **What to do.** '], ['The fee is $5.', true]])).toEqual([]);
    expect(uncited([['1. **Fee disclosure.** '], ['The fee is $5.', true]])).toEqual([]);
  });

  it('never ends a mark inside a bold span', () => {
    expect(uncited([['**Use a password. Keep it safe.** Lock the door.']]).every((text) => text.split('**').length % 2 === 1)).toBe(true);
  });

  it('leaves the unfinished last sentence of a cut-off answer alone, and marks the finished ones', () => {
    expect(uncited([['The fee is $5. These turn the']], true)).toEqual(['The fee is $5.']);
    expect(uncited([['The fee is $5. These turn the']])).toHaveLength(2);
  });

  it.each([
    ['a rule', '\n---'],
    ['a line of spaces', '\n  '],
    ['an empty row', '\n| | |\n| Wise | $7 |'],
  ])('marks an uncited table row with %s right after it', (_, after) => {
    const segments: [string, boolean?][] = [['| Rule | Limit |\n|---|---|\n'], ['| Reg E | 60 days |', true], [`\n| PSD2 | 13 months |${after}`]];
    expect(uncited(segments)[0]).toMatch(/13 months \|$/);
  });

  it('marks a single table row without a header when a rule follows it', () => {
    expect(flagged('| PSD2 | 13 months |\n---')).toBe(1);
  });

  it.each(['---|---', '|---|---', '---|---|', ':--|--:'])('skips the header of a cited table whose separator row is %s', (separator) => {
    const table: [string, boolean?][] = [[`| Rule | Limit is |\n${separator}\n`], ['| Reg E | 60 days |', true]];
    expect(uncited(table)).toEqual([]);
    expect(uncited([...table, ['\n| PSD2 | 13 months |']])).toHaveLength(1);
    expect(uncited([...table, [`\n| PSD2 | 13 months |\n${separator}`]])).toHaveLength(1);
  });

  it.each(['---|---', '|---|---|'])('marks an uncited first row between two %s lines', (separator) => {
    expect(uncited([[`| Rule | Limit |\n${separator}\n| PSD2 | 13 months |\n${separator}\n`], ['| Reg E | 60 days |', true]])).toHaveLength(1);
  });

  it.each(['---|---', '|---|---', '---|---\n| | |', '---|---\n|---|---|'])('marks a lone uncited row when %j but no row with text follows it', (rest) => {
    expect(flagged(`| PSD2 | 13 months |\n${rest}`)).toBe(1);
  });

  it.each(['| | |', '|', ' | '])('marks a single uncited table row when a line of pipes without dashes (%s) follows it', (line) => {
    expect(flagged(`| PSD2 | 13 months |\n${line}`)).toBe(1);
  });
});
