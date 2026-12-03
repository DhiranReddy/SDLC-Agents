import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { pool } from "./db.js";
import { createLogger, currentLogger } from "./observability/logger.js";

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
const LOCK_KEY = "agentic-sdlc-migrations";
const migrationFile = /^\d+_[\w.-]+\.sql$/;

export async function listMigrations(directory = MIGRATIONS_DIR): Promise<string[]> {
  return (await readdir(directory)).filter((name) => migrationFile.test(name)).sort();
}

// Applies every pending migration in filename order, each in its own transaction.
// A session advisory lock keeps concurrently starting servers from racing each other.
export async function runMigrations(options: {
  pool?: pg.Pool;
  directory?: string;
  log?: (message: string) => void;
} = {}): Promise<string[]> {
  const db = options.pool ?? pool;
  const directory = options.directory ?? MIGRATIONS_DIR;
  const log = options.log ?? ((message: string) => currentLogger().info({ event: "database.migration" }, message));
  const files = await listMigrations(directory);
  const applied: string[] = [];
  const client = await db.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [LOCK_KEY]);
    try {
      await client.query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
      );
      const done = new Set(
        (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(({ name }) => name),
      );
      for (const name of files) {
        if (done.has(name)) continue;
        const sql = await readFile(path.join(directory, name), "utf8");
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations(name) VALUES ($1) ON CONFLICT DO NOTHING", [name]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw new Error(
            `migration ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        }
        applied.push(name);
        log(`Applied migration ${name}`);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
  if (!applied.length) log("Database schema is up to date");
  return applied;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const log = createLogger("maintenance").child({ component: "migrations" });
  try {
    await runMigrations({ log: (message) => log.info({ event: "database.migration" }, message) });
  } catch (error) {
    log.error({ event: "database.migration.failed", err: error }, "Database migration failed");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
