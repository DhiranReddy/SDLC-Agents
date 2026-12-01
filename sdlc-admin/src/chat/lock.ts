import type pg from "pg";
import { pool } from "../db.js";

/**
 * Takes the per-session Postgres advisory lock on a dedicated connection, so only one agent turn runs per
 * conversation across every API instance. Returns the release function, or null when another turn holds it.
 */
export async function tryLockChatSession(sessionId: string, db: Pick<pg.Pool, "connect"> = pool): Promise<(() => Promise<void>) | null> {
  const client = await db.connect();
  try {
    const result = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended('chat_session:' || $1, 0)) AS locked",
      [sessionId],
    );
    if (!result.rows[0]?.locked) {
      client.release();
      return null;
    }
  } catch (error) {
    client.release(true);
    throw error;
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    try {
      await client.query("SELECT pg_advisory_unlock(hashtextextended('chat_session:' || $1, 0))", [sessionId]);
      client.release();
    } catch (error) {
      // Dropping the connection releases its session-level locks.
      client.release(error instanceof Error ? error : true);
    }
  };
}
