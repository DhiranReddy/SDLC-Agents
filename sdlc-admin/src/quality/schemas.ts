import { z } from "zod";
import { isLicenseIdentifier } from "./license.js";

export const shaSchema = z.string().regex(/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/).transform((value) => value.toLowerCase());
export const kindSchema = z.enum(["sarif", "coverage", "dependencies"]);
export const severitySchema = z.enum(["critical", "high", "medium", "low", "info"]);
export const policySchema = z.object({
  enabled: z.boolean(),
  required_kinds: z.array(kindSchema).max(3).refine((v) => new Set(v).size === v.length),
  blocked_severities: z.array(severitySchema).max(5).refine((v) => new Set(v).size === v.length),
  blocked_licenses: z.array(z.string().trim().min(1).max(100).refine(isLicenseIdentifier)).max(100),
  minimum_coverage: z.number().min(0).max(100).nullable(),
}).strict();
export type QualityPolicy = z.infer<typeof policySchema>;
export const defaultQualityPolicy: QualityPolicy = {
  enabled: false, required_kinds: [], blocked_severities: [], blocked_licenses: [], minimum_coverage: null,
};
export const importSchema = z.object({
  commit_sha: shaSchema,
  kind: kindSchema,
  source: z.string().trim().min(1).max(500),
  payload: z.unknown(),
}).strict();
export const exceptionSchema = z.object({
  commit_sha: shaSchema,
  target_type: z.enum(["policy", "finding"]),
  target_key: z.string().trim().min(1).max(100),
  reason: z.string().trim().min(1).max(2000),
  expires_at: z.iso.datetime({ offset: true }),
}).strict();
export const reportOut = z.object({
  id: z.string().uuid(), commit_sha: z.string(), kind: kindSchema, source: z.string(),
  recorded_by: z.string(), provenance: z.literal("operator_imported"),
  evidence: z.object({
    findings: z.array(z.object({ name: z.string(), severity: severitySchema, license: z.string().optional() })),
    coverage: z.number().optional(), vulnerabilities_reported: z.boolean().optional(),
  }),
  created_at: z.string(),
});
export const exceptionOut = z.object({
  id: z.string().uuid(), commit_sha: z.string(), target_type: z.enum(["policy", "finding"]), target_key: z.string(),
  reason: z.string(), expires_at: z.string(), created_by: z.string(), created_at: z.string(),
  revoked_at: z.string().nullable(), revoked_by: z.string().nullable(),
});
export const gateOut = z.object({ status: z.enum(["passed", "failed", "not_configured"]), reasons: z.array(z.string()) });
