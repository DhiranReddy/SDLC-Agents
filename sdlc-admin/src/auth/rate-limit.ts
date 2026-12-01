import { pool, type Queryable } from "../db.js";
import { sha256 } from "./tokens.js";

const storedKey = (key: string) => (key.length <= 200 ? key : `sha256:${sha256(key)}`);

/**
 * Fixed-window attempt counter in Postgres, shared by every API instance.
 * Records an attempt; returns seconds to wait when the key is over its limit, else 0.
 */
export async function hitRateLimit(key: string, limit: number, windowMs: number, db: Queryable = pool): Promise<number> {
  const result = await db.query<{ count: number; wait: number }>(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES ($1, 1, clock_timestamp() + $2 * interval '1 millisecond')
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.reset_at <= clock_timestamp() THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= clock_timestamp() THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
     RETURNING count, GREATEST(1, ceil(extract(epoch FROM reset_at - clock_timestamp())))::int AS wait`,
    [storedKey(key), windowMs],
  );
  if (Math.random() < 0.01) {
    await db.query("DELETE FROM rate_limits WHERE reset_at <= now()").catch(() => undefined);
  }
  const { count, wait } = result.rows[0];
  return count > limit ? wait : 0;
}

export async function resetRateLimit(key: string, db: Queryable = pool): Promise<void> {
  await db.query("DELETE FROM rate_limits WHERE key = $1", [storedKey(key)]);
}
