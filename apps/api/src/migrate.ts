import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./db.js";

const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
const migration = "0001_initial.sql";

async function runMigration(): Promise<void> {
  const sql = await readFile(path.join(directory, migration), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('agentic-sdlc-migrations'))");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const alreadyApplied = await client.query(
      "SELECT 1 FROM schema_migrations WHERE name = $1",
      [migration],
    );
    if (alreadyApplied.rowCount) {
      await client.query("COMMIT");
      console.info(`${migration} already applied`);
      return;
    }
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations(name) VALUES ($1) ON CONFLICT DO NOTHING", [migration]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  console.info(`Applied ${migration}`);
}

try {
  await runMigration();
} finally {
  await pool.end();
}
