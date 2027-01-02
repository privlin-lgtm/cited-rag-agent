import type { Usage } from '@anthropic-ai/sdk/resources/messages';

export const usdPerMTok = {
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
} as const;

export type PricedModel = keyof typeof usdPerMTok;
export type TokenCounts = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

export const tokenCounts = (usage: Usage): TokenCounts => ({
  inputTokens: usage.input_tokens,
  outputTokens: usage.output_tokens,
  cacheReadTokens: usage.cache_read_input_tokens ?? 0,
  cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
});

export const costUsd = (model: PricedModel, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }: TokenCounts) => {
  const price = usdPerMTok[model];
  return (inputTokens * price.input + outputTokens * price.output + cacheReadTokens * price.cacheRead + cacheWriteTokens * price.cacheWrite) / 1e6;
};
