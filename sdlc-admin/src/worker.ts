import pino from "pino";
import { settings } from "./config.js";
import { pool } from "./db.js";
import { startWorker } from "./jobs/queue.js";
import { isEntryPoint, startupProblems } from "./main.js";
import { runMigrations } from "./migrate.js";
import { startMetricsServer } from "./observability/server.js";

// Standalone job worker for production: run it with WORKER_ENABLED=false on the API instances.
// It also recovers abandoned jobs and runs, and applies data retention (see src/maintenance).
if (isEntryPoint(import.meta.url)) {
  const log = pino({ level: settings.LOG_LEVEL, base: { service: "worker" } });
  const problems = startupProblems();
  if (problems.length) {
    log.error(problems.join("; "));
    process.exit(1);
  }
  await runMigrations({ log: (message) => log.info(message) });
  const metrics = settings.METRICS_WORKER_PORT ? await startMetricsServer(settings.METRICS_WORKER_PORT) : null;
  if (metrics) log.info({ port: settings.METRICS_WORKER_PORT }, "worker metrics listening on /metrics");
  const worker = startWorker(log);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      metrics?.close();
      void worker.stop().then(() => pool.end());
    });
  }
}
