import { pool, type Queryable } from "../db.js";

export interface AuditEntry {
  id: string;
  actor: string;
  actor_name: string | null;
  actor_picture_url: string | null;
  action: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface AuditPage {
  items: AuditEntry[];
  /** Pass as `before` to load the next (older) page; null when there are no more entries. */
  next_before: string | null;
  /** Distinct actions recorded for the org, for filtering. */
  actions: string[];
}

const cursorPattern = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\|([0-9a-f-]{36})$/i;

export function parseAuditCursor(value: string | undefined): { at: string; id: string } | null {
  const match = value ? cursorPattern.exec(value) : null;
  return match ? { at: match[1], id: match[2] } : null;
}

export const isAuditCursor = (value: string) => cursorPattern.test(value);

/**
 * Newest-first audit entries for an org. `action` matches exactly or as a prefix category
 * ("team" matches "team.invite_create"). `before` is the opaque `next_before` cursor of the previous page.
 */
export async function listAudit(
  orgId: string,
  options: { limit: number; before?: string; action?: string; actor?: string },
  db: Queryable = pool,
): Promise<AuditPage> {
  const cursor = parseAuditCursor(options.before);
  const result = await db.query<{
    id: string; actor: string; actor_name: string | null; actor_picture_url: string | null; action: string;
    detail: Record<string, unknown> | null; created_at: Date; created_at_cursor: string;
  }>(
    `SELECT a.id, a.actor, u.name AS actor_name, u.picture_url AS actor_picture_url, a.action, a.detail, a.created_at,
            to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
     FROM audit_log a LEFT JOIN users u ON lower(u.email) = lower(a.actor)
     WHERE a.org_id = $1
       AND ($2::timestamptz IS NULL OR (a.created_at, a.id) < ($2::timestamptz, $5::uuid))
       AND ($3::text IS NULL OR a.action = $3 OR a.action LIKE $3 || '.%')
       AND ($6::text IS NULL OR lower(a.actor) = lower($6))
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT $4`,
    [orgId, cursor?.at ?? null, options.action ?? null, options.limit + 1, cursor?.id ?? null, options.actor ?? null],
  );
  const rows = result.rows.slice(0, options.limit);
  const actions = await db.query<{ action: string }>(
    "SELECT DISTINCT action FROM audit_log WHERE org_id = $1 ORDER BY action",
    [orgId],
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      actor: row.actor,
      actor_name: row.actor_name,
      actor_picture_url: row.actor_picture_url,
      action: row.action,
      detail: row.detail ?? {},
      created_at: row.created_at.toISOString(),
    })),
    // Microsecond cursor: JS dates drop sub-millisecond precision and would repeat or skip rows.
    next_before: result.rows.length > options.limit ? `${rows[rows.length - 1].created_at_cursor}|${rows[rows.length - 1].id}` : null,
    actions: actions.rows.map((row) => row.action),
  };
}
