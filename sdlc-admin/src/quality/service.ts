import { audit } from "../audit.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { badRequest, forbidden, notFound } from "../errors.js";
import { adminRoles, hasRole, pushRoles, type AuthenticatedUser } from "../models.js";
import { assertProjectRole } from "../projects.js";
import { normalize, type Evidence } from "./normalize.js";
import { licenseTokens } from "./license.js";
import { defaultQualityPolicy, exceptionSchema, importSchema, policySchema, shaSchema, type QualityPolicy } from "./schemas.js";
import { z } from "zod";

async function project(orgId: string, projectId: string, db: Queryable = pool, lock = false) {
  const found = await db.query(`SELECT 1 FROM projects WHERE org_id=$1 AND id=$2${lock ? " FOR UPDATE" : ""}`, [orgId, projectId]);
  if (!found.rowCount) throw notFound("Project not found");
}

function admin(user: AuthenticatedUser) {
  if (!hasRole(user.role, adminRoles)) throw forbidden("Only a Super admin can manage quality policies and exceptions");
}
function publisher(user: AuthenticatedUser) {
  if (!hasRole(user.role, pushRoles)) throw forbidden();
}
function validSha(value: string) {
  const parsed = shaSchema.safeParse(value);
  if (!parsed.success) throw badRequest("Commit SHA must be a full 40- or 64-character hexadecimal hash");
  return parsed.data;
}
function isoRows<T>(rows: T[]): T[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row as object).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])) as T);
}

export async function getQualityPolicy(orgId: string, projectId: string, db: Queryable = pool): Promise<QualityPolicy> {
  await project(orgId, projectId, db);
  const result = await db.query<{ policy: unknown }>("SELECT policy FROM quality_policies WHERE org_id=$1 AND project_id=$2", [orgId, projectId]);
  if (!result.rows[0]) return defaultQualityPolicy;
  const parsed = policySchema.safeParse(result.rows[0].policy);
  if (!parsed.success) throw badRequest("Invalid saved quality policy");
  return parsed.data;
}
export async function saveQualityPolicy(user: AuthenticatedUser, projectId: string, input: QualityPolicy) {
  admin(user);
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) throw badRequest("Invalid quality policy");
  await inTransaction(async (db) => {
    await project(user.org_id, projectId, db, true);
    await db.query(`INSERT INTO quality_policies (org_id,project_id,policy) VALUES ($1,$2,$3)
      ON CONFLICT (project_id) DO UPDATE SET policy=EXCLUDED.policy, updated_at=now()
      WHERE quality_policies.org_id=EXCLUDED.org_id`, [user.org_id, projectId, JSON.stringify(parsed.data)]);
    await audit(user.org_id, user.email, "quality.policy_saved", { project_id: projectId, policy: parsed.data }, db);
  });
  return parsed.data;
}
export async function importQualityReport(user: AuthenticatedUser, projectId: string, input: z.input<typeof importSchema>) {
  publisher(user);
  const parsed = importSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Invalid report metadata");
  const value = parsed.data;
  if (Buffer.byteLength(JSON.stringify(value.payload) ?? "", "utf8") > 2_000_000) throw badRequest("Evidence exceeds 2 MB");
  const evidence = normalize(value.kind, value.payload);
  if (evidence.findings.length > 10000) throw badRequest("Too many findings");
  return inTransaction(async (db) => {
    await project(user.org_id, projectId, db, true);
    await assertProjectRole(user, projectId, "push", db);
    const result = await db.query(`INSERT INTO quality_reports
      (org_id,project_id,commit_sha,kind,source,recorded_by_id,recorded_by,evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id,commit_sha,kind,source,recorded_by,provenance,evidence,created_at`,
    [user.org_id, projectId, value.commit_sha, value.kind, value.source, user.id, user.email, JSON.stringify(evidence)]);
    await audit(user.org_id, user.email, "quality.report_imported", { project_id: projectId, report_id: result.rows[0].id, commit_sha: value.commit_sha, kind: value.kind, source: value.source }, db);
    return isoRows(result.rows)[0];
  });
}
export async function listQualityReports(orgId: string, projectId: string, sha?: string) {
  await project(orgId, projectId);
  const result = await pool.query(`SELECT id,commit_sha,kind,source,recorded_by,provenance,evidence,created_at
    FROM quality_reports WHERE org_id=$1 AND project_id=$2 AND ($3::text IS NULL OR commit_sha=$3)
    ORDER BY sequence DESC LIMIT 100`, [orgId, projectId, sha ? validSha(sha) : null]);
  return { items: isoRows(result.rows) };
}
export async function listQualityExceptions(orgId: string, projectId: string, sha?: string) {
  await project(orgId, projectId);
  const result = await pool.query(`SELECT id,commit_sha,target_type,target_key,reason,expires_at,created_by,created_at,revoked_at,revoked_by
    FROM quality_exceptions WHERE org_id=$1 AND project_id=$2 AND ($3::text IS NULL OR commit_sha=$3)
    ORDER BY created_at DESC LIMIT 100`, [orgId, projectId, sha ? validSha(sha) : null]);
  return { items: isoRows(result.rows) };
}
export async function createQualityException(user: AuthenticatedUser, projectId: string, input: z.input<typeof exceptionSchema>) {
  admin(user);
  const parsed = exceptionSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Invalid exception");
  const value = parsed.data;
  if (Date.parse(value.expires_at) <= Date.now()) throw badRequest("Exception expiry must be in the future");
  return inTransaction(async (db) => {
    await project(user.org_id, projectId, db, true);
    if (value.target_type === "policy") {
      if (!["missing:sarif", "missing:coverage", "missing:dependencies", "coverage"].includes(value.target_key)) throw badRequest("Unknown policy target");
    } else {
      const match = /^([0-9a-f-]{36}):([0-9]+)$/i.exec(value.target_key);
      if (!match || !z.string().uuid().safeParse(match[1]).success) throw badRequest("Invalid finding target");
      const report = await db.query<{ evidence: Evidence }>("SELECT evidence FROM quality_reports WHERE org_id=$1 AND project_id=$2 AND commit_sha=$3 AND id=$4", [user.org_id, projectId, value.commit_sha, match[1]]);
      if (!report.rows[0]?.evidence.findings[Number(match[2])]) throw badRequest("Finding not found for this SHA");
    }
    const result = await db.query(`INSERT INTO quality_exceptions
      (org_id,project_id,commit_sha,target_type,target_key,reason,expires_at,created_by_id,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING id,commit_sha,target_type,target_key,reason,expires_at,created_by,created_at,revoked_at,revoked_by`,
    [user.org_id, projectId, value.commit_sha, value.target_type, value.target_key, value.reason, value.expires_at, user.id, user.email]);
    await audit(user.org_id, user.email, "quality.exception_created", { project_id: projectId, exception_id: result.rows[0].id, ...value }, db);
    return isoRows(result.rows)[0];
  });
}
export async function revokeQualityException(user: AuthenticatedUser, projectId: string, id: string) {
  admin(user);
  return inTransaction(async (db) => {
    await project(user.org_id, projectId, db, true);
    const result = await db.query(`UPDATE quality_exceptions SET revoked_at=now(),revoked_by=$4
      WHERE org_id=$1 AND project_id=$2 AND id=$3 AND revoked_at IS NULL
      RETURNING id,commit_sha,target_type,target_key,reason,expires_at,created_by,created_at,revoked_at,revoked_by`, [user.org_id, projectId, id, user.email]);
    if (!result.rowCount) throw notFound("Active exception not found");
    await audit(user.org_id, user.email, "quality.exception_revoked", { project_id: projectId, exception_id: id }, db);
    return isoRows(result.rows)[0];
  });
}

export async function evaluateQuality(orgId: string, projectId: string, commitSha: string, db: Queryable = pool): Promise<{ status: "passed" | "failed" | "not_configured"; reasons: string[] }> {
  const sha = validSha(commitSha);
  const policy = await getQualityPolicy(orgId, projectId, db);
  if (!policy.enabled) return { status: "not_configured", reasons: [] };
  const reports = await db.query<{ id: string; kind: string; evidence: Evidence }>(`SELECT DISTINCT ON (kind) id,kind,evidence
    FROM quality_reports WHERE org_id=$1 AND project_id=$2 AND commit_sha=$3 ORDER BY kind,sequence DESC`, [orgId, projectId, sha]);
  const exceptions = await db.query<{ target_type: string; target_key: string }>(`SELECT target_type,target_key FROM quality_exceptions
    WHERE org_id=$1 AND project_id=$2 AND commit_sha=$3 AND revoked_at IS NULL AND expires_at > clock_timestamp()`, [orgId, projectId, sha]);
  const waived = new Set(exceptions.rows.map((e) => `${e.target_type}:${e.target_key}`));
  const reasons: string[] = [];
  const fail = (type: string, key: string, message: string) => {
    if (!waived.has(`${type}:${key}`)) reasons.push(`${type}:${key} — ${message}`);
  };
  const required = new Set(policy.required_kinds);
  if (policy.minimum_coverage !== null) required.add("coverage");
  if (policy.blocked_licenses.length) required.add("dependencies");
  if (policy.blocked_severities.length) { required.add("sarif"); required.add("dependencies"); }
  for (const kind of required) if (!reports.rows.some((r) => r.kind === kind)) fail("policy", `missing:${kind}`, `Missing ${kind} report`);
  const blockedLicenses = new Set(policy.blocked_licenses.map((l) => l.toLowerCase()));
  for (const report of reports.rows) {
    const evidence = report.evidence;
    if (!evidence || !Array.isArray(evidence.findings) || (report.kind === "coverage" && (typeof evidence.coverage !== "number" || evidence.coverage < 0 || evidence.coverage > 100))) {
      fail("policy", `invalid:${report.kind}`, `Invalid ${report.kind} evidence`);
      continue;
    }
    if (report.kind === "dependencies" && policy.blocked_severities.length && evidence.vulnerabilities_reported !== true) {
      fail("policy", "invalid:dependencies", "Dependency vulnerability results were not included");
    }
    if (report.kind === "coverage" && policy.minimum_coverage !== null && evidence.coverage! < policy.minimum_coverage) fail("policy", "coverage", `Coverage ${evidence.coverage}% is below ${policy.minimum_coverage}%`);
    evidence.findings.forEach((finding, i) => {
      if (!finding || typeof finding.name !== "string" || !["critical", "high", "medium", "low", "info"].includes(finding.severity)) {
        fail("policy", `invalid:${report.kind}`, `Invalid ${report.kind} finding`);
      } else if (finding.license && policy.blocked_licenses.length) {
        try {
          const tokens = licenseTokens(finding.license).map((token) => token.toLowerCase());
          if (tokens.some((token) => ["unknown", "none", "noassertion"].includes(token) || blockedLicenses.has(token))) {
            fail("finding", `${report.id}:${i}`, `License ${finding.license} for ${finding.name}`);
          }
        } catch {
          fail("policy", `invalid:${report.kind}`, `Invalid ${report.kind} license`);
        }
      } else if (!finding.license && policy.blocked_severities.includes(finding.severity)) {
        fail("finding", `${report.id}:${i}`, `${finding.severity} severity: ${finding.name}`);
      }
    });
  }
  return { status: reasons.length ? "failed" : "passed", reasons };
}
