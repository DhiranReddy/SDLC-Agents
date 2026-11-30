import { pool, type Queryable } from "./db.js";

export async function audit(
  orgId: string | null,
  actor: string,
  action: string,
  detail: Record<string, unknown> = {},
  db: Queryable = pool,
): Promise<void> {
  await db.query(
    "INSERT INTO audit_log (org_id, actor, action, detail) VALUES ($1, $2, $3, $4)",
    [orgId, actor, action, JSON.stringify(detail)],
  );
}
