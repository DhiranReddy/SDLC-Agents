import { z } from "zod";

/** USD per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
}
export type PriceTable = Record<string, ModelPrice>;

const priceTable = z.record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }));

/**
 * Optional per-model prices from the USAGE_PRICES environment variable, e.g.
 * `{"claude-opus-5":{"input":15,"output":75}}` (USD per million tokens). A "default" entry prices any other model.
 * Returns null when unset or invalid, in which case usage is reported in tokens only.
 */
export function parsePrices(raw: string | undefined = process.env.USAGE_PRICES): PriceTable | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = priceTable.safeParse(JSON.parse(raw));
    return parsed.success && Object.keys(parsed.data).length ? parsed.data : null;
  } catch {
    return null;
  }
}

export function priceFor(prices: PriceTable | null, model: string): ModelPrice | null {
  return prices?.[model] ?? prices?.default ?? null;
}

export function estimateCost(price: ModelPrice | null, inputTokens: number, outputTokens: number): number | null {
  if (!price) return null;
  return Math.round(((inputTokens * price.input + outputTokens * price.output) / 1_000_000) * 10_000) / 10_000;
}
