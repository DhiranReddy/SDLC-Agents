import { spawnSync } from "node:child_process";
import path from "node:path";
import pg from "pg";
import { settings } from "../../src/config.js";

const name = "sdlc_evidence_f7f1ff7c";
const adminUrl = new URL(settings.DATABASE_URL);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  const found = await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [name]);
  if (found.rowCount && !process.argv.includes("--existing")) throw new Error("Isolated evidence database already exists; refusing to reuse it without --existing");
  if (!found.rowCount) await admin.query(`CREATE DATABASE ${name}`);
} finally { await admin.end(); }
const testUrl = new URL(settings.DATABASE_URL);
testUrl.pathname = `/${name}`;
const tests = process.argv.includes("--main") ? ["tests/main.test.ts"] : ["tests/evidence/evidence.test.ts", "tests/evidence/main-import.test.ts"];
const child = spawnSync(process.execPath, [path.resolve("../node_modules/tsx/dist/cli.mjs"), "--test", ...tests], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: testUrl.toString(), SECRETS_FILE: path.resolve("tests/evidence/no-secrets.yaml"),
    SECURITY_JWT_SECRET: Buffer.alloc(32, 1).toString("base64"), ENVIRONMENT: "development" },
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
