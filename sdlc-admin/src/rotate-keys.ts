import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./db.js";
import { decryptSecret, encryptSecret, needsReencryption } from "./secrets.js";
import { createLogger, currentLogger } from "./observability/logger.js";

/** Every column holding a value from encryptSecret. */
export const ENCRYPTED_COLUMNS = [
  { table: "oauth_connections", columns: ["access_token_ciphertext", "refresh_token_ciphertext"] },
  { table: "user_model_connections", columns: ["api_key_ciphertext"] },
  { table: "notification_channels", columns: ["target_ciphertext"] },
  { table: "notification_connection_requests", columns: ["target_ciphertext"] },
  { table: "workspace_mcp_servers", columns: ["headers_ciphertext"] },
  { table: "team_creation_invites", columns: ["token_ciphertext"] },
] as const;

export interface RotationReport {
  table: string;
  column: string;
  checked: number;
  reencrypted: number;
}

/**
 * Re-encrypts stored secrets with the current security.encryption_key. Run it after moving the old key to
 * security.previous_encryption_keys; once it reports nothing left to re-encrypt, the old key can be removed.
 */
export async function rotateKeys(options: { dryRun?: boolean; log?: (message: string) => void } = {}): Promise<RotationReport[]> {
  const log = options.log ?? ((message: string) => currentLogger().info({ event: "secrets.rotation.progress" }, message));
  const reports: RotationReport[] = [];
  for (const { table, columns } of ENCRYPTED_COLUMNS) {
    for (const column of columns) {
      const client = await pool.connect();
      const report = { table, column, checked: 0, reencrypted: 0 };
      try {
        await client.query("BEGIN");
        const idColumn = table === "team_creation_invites" ? "invite_id" : "id";
        const rows = await client.query<{ id: string; value: string }>(
          `SELECT ${idColumn} AS id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL FOR UPDATE`,
        );
        for (const row of rows.rows) {
          report.checked += 1;
          if (!needsReencryption(row.value)) continue;
          const fresh = encryptSecret(decryptSecret(row.value));
          if (!options.dryRun) await client.query(`UPDATE ${table} SET ${column} = $2 WHERE ${idColumn} = $1`, [row.id, fresh]);
          report.reencrypted += 1;
        }
        await client.query(options.dryRun ? "ROLLBACK" : "COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${table}.${column}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      } finally {
        client.release();
      }
      log(`${table}.${column}: ${report.checked} checked, ${report.reencrypted} ${options.dryRun ? "would be " : ""}re-encrypted`);
      reports.push(report);
    }
  }
  return reports;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const log = createLogger("maintenance").child({ component: "key-rotation" });
  try {
    await rotateKeys({ dryRun: process.argv.includes("--dry-run"), log: (message) => log.info({ event: "secrets.rotation.progress" }, message) });
  } catch (error) {
    log.error({ event: "secrets.rotation.failed", err: error }, "Key rotation failed");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
