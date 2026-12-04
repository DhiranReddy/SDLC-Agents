import { settings } from "./config.js";
import { pool } from "./db.js";
import { processJobById, startWorker } from "./jobs/queue.js";
import { isEntryPoint, startupProblems } from "./main.js";
import { runMigrations } from "./migrate.js";
import { startMetricsServer } from "./observability/server.js";
import { createLogger } from "./observability/logger.js";
import { startTracing } from "./observability/tracing.js";
import { failureDetails } from "./observability/failures.js";

// Standalone job worker for production: run it with WORKER_ENABLED=false on the API instances.
// It also recovers abandoned jobs and runs, and applies data retention (see src/maintenance).
if (isEntryPoint(import.meta.url)) {
  const log = createLogger("worker");
  process.on("uncaughtExceptionMonitor", (error) => log.fatal({ event: "process.crashed", err: error, ...failureDetails(error) }, "Worker process cannot continue"));
  const problems = startupProblems();
  if (problems.length) {
    log.error(problems.join("; "));
    process.exit(1);
  }
  const stopTracing = await startTracing("worker", log);
  await runMigrations({ log: (message) => log.info({ event: "database.migration" }, message) });
  const metrics = settings.METRICS_WORKER_PORT ? await startMetricsServer(settings.METRICS_WORKER_PORT) : null;
  if (metrics) log.info({ port: settings.METRICS_WORKER_PORT }, "worker metrics listening on /metrics");
  if (settings.WORKER_JOB_ID !== undefined) {
    try {
      await processJobById(settings.WORKER_JOB_ID, log);
      log.info({ event: "worker.job_finished", job_id: settings.WORKER_JOB_ID }, "Hosted worker finished the queued job");
    } catch (error) {
      log.error({ event: "worker.job_failed", job_id: settings.WORKER_JOB_ID, err: error, ...failureDetails(error) }, "Hosted worker could not finish the queued job");
      process.exitCode = 1;
    } finally {
      metrics?.close();
      await stopTracing();
      await pool.end();
    }
  } else {
    const worker = startWorker(log);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        metrics?.close();
        void worker.stop().then(async () => {
          log.info({ event: "worker.stopping", signal }, "Worker shutting down");
          await stopTracing();
          await pool.end();
        });
      });
    }
  }
}
