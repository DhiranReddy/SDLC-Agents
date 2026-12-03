import { z } from "zod";

export const shaSchema = z.string().regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/).transform((value) => value.toLowerCase());
export const searchInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
  commit_sha: shaSchema.optional(),
}).strict();
export const searchResultSchema = z.object({
  run_id: z.string().uuid(),
  commit_sha: shaSchema,
  indexed_at: z.string(),
  query: z.string(),
  truncated: z.boolean(),
  truncation_reasons: z.array(z.string()),
  excluded_count: z.number().int().nonnegative(),
  results_truncated: z.boolean(),
  suggestions_truncated: z.boolean(),
  matches: z.array(z.object({ path: z.string(), line: z.number().int().nullable(), excerpt: z.string().nullable() })),
  affected_components: z.array(z.object({ path: z.string(), reason: z.string() })),
  relevant_tests: z.array(z.object({ path: z.string(), reason: z.string() })),
  advisory: z.string(),
});
export type SearchInput = z.input<typeof searchInputSchema>;
export type SearchResult = z.output<typeof searchResultSchema>;
