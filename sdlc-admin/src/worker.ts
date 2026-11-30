import pino from "pino";
import { settings } from "./config.js";
import { pool } from "./db.js";
import { startWorker } from "./jobs/queue.js";
import { isEntryPoint, startupProblems } from "./main.js";
import { runMigrations } from "./migrate.js";

// Standalone job worker for production: run it with WORKER_ENABLED=false on the API instances.
if (isEntryPoint(import.meta.url)) {
  const log = pino({ level: settings.LOG_LEVEL });
  const problems = startupProblems();
  if (problems.length) {
    log.error(problems.join("; "));
    process.exit(1);
  }
  await runMigrations({ log: (message) => log.info(message) });
  const worker = startWorker(log);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void worker.stop().then(() => pool.end());
    });
  }
}
