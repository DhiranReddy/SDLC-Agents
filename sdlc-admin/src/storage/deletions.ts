import { pool } from "../db.js";
import { storage } from "./index.js";

/**
 * Deletes blobs whose rows are gone. Deleting a chat_attachments row queues its key in storage_deletions (a trigger,
 * so cascades are covered too); a key leaves the queue once the blob is removed.
 */
export async function removeQueuedBlobs(keys?: string[], limit = 500): Promise<number> {
  // The sweep skips just-queued keys so it does not race the request that is deleting them itself.
  const queued = keys
    ? keys
    : (await pool.query<{ storage_key: string }>(
      "SELECT storage_key FROM storage_deletions WHERE created_at < now() - interval '1 minute' ORDER BY created_at LIMIT $1",
      [limit],
    )).rows.map((row) => row.storage_key);
  let removed = 0;
  for (const key of queued) {
    try {
      await storage().delete(key);
    } catch {
      // Left queued; retried on the next maintenance pass.
      continue;
    }
    await pool.query("DELETE FROM storage_deletions WHERE storage_key = $1", [key]);
    removed += 1;
  }
  return removed;
}
