import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type pg from "pg";
import { listMigrations, runMigrations } from "../src/migrate.js";

async function migrationDir(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "migrations-"));
  for (const [name, sql] of Object.entries(files)) await writeFile(path.join(directory, name), sql);
  return directory;
}

function fakePool(applied: string[], failOn?: string) {
  const queries: string[] = [];
  let released = false;
  const client = {
    async query(sql: string) {
      queries.push(sql);
      if (sql === failOn) throw new Error("boom");
      if (sql.startsWith("SELECT name FROM schema_migrations")) return { rows: applied.map((name) => ({ name })) };
      return { rows: [] };
    },
    release() {
      released = true;
    },
  };
  return { pool: { connect: async () => client } as unknown as pg.Pool, queries, isReleased: () => released };
}

test("only numbered .sql files are migrations, in filename order", async () => {
  const directory = await migrationDir({
    "0002_b.sql": "", "0001_a.sql": "", "0010_c.sql": "", "README.md": "", "notes.sql": "",
  });
  try {
    assert.deepEqual(await listMigrations(directory), ["0001_a.sql", "0002_b.sql", "0010_c.sql"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("pending migrations apply in order and applied ones are skipped", async () => {
  const directory = await migrationDir({ "0001_a.sql": "SQL A", "0002_b.sql": "SQL B", "0003_c.sql": "SQL C" });
  const fake = fakePool(["0001_a.sql"]);
  try {
    const applied = await runMigrations({ pool: fake.pool, directory, log: () => undefined });
    assert.deepEqual(applied, ["0002_b.sql", "0003_c.sql"]);
    assert.ok(!fake.queries.includes("SQL A"));
    assert.ok(fake.queries.indexOf("SQL B") < fake.queries.indexOf("SQL C"));
    assert.match(fake.queries.at(-1) ?? "", /pg_advisory_unlock/);
    assert.ok(fake.isReleased());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migrations with the same numeric prefix are tracked by full filename", async () => {
  const directory = await migrationDir({ "0006_chat_pins.sql": "PINS", "0006_resumable_runs.sql": "RESUME" });
  try {
    for (const [done, pending] of [
      ["0006_chat_pins.sql", "0006_resumable_runs.sql"],
      ["0006_resumable_runs.sql", "0006_chat_pins.sql"],
    ]) {
      const fake = fakePool([done]);
      assert.deepEqual(await runMigrations({ pool: fake.pool, directory, log: () => undefined }), [pending]);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a failing migration is rolled back and stops later ones", async () => {
  const directory = await migrationDir({ "0001_a.sql": "BAD SQL", "0002_b.sql": "SQL B" });
  const fake = fakePool([], "BAD SQL");
  try {
    await assert.rejects(
      runMigrations({ pool: fake.pool, directory, log: () => undefined }),
      /migration 0001_a\.sql failed: boom/,
    );
    assert.ok(fake.queries.includes("ROLLBACK"));
    assert.ok(!fake.queries.includes("SQL B"));
    assert.match(fake.queries.at(-1) ?? "", /pg_advisory_unlock/);
    assert.ok(fake.isReleased());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
