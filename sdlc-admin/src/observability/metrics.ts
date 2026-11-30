// Minimal Prometheus text-format (v0.0.4) metrics registry; no client library needed.

type Labels = Record<string, string | number>;

const escapeLabel = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n");
const escapeHelp = (value: string) => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");

function formatValue(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "+Inf";
  if (value === -Infinity) return "-Inf";
  return String(value);
}

function labelText(names: readonly string[], values: readonly string[], extra?: [string, string]): string {
  const pairs = names.map((name, index) => `${name}="${escapeLabel(values[index])}"`);
  if (extra) pairs.push(`${extra[0]}="${escapeLabel(extra[1])}"`);
  return pairs.length ? `{${pairs.join(",")}}` : "";
}

interface Metric {
  readonly name: string;
  render(): string;
}

abstract class LabelledMetric<T> implements Metric {
  protected readonly series = new Map<string, { values: string[]; data: T }>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly string[] = [],
  ) {
    if (!/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(name)) throw new Error(`invalid metric name ${name}`);
  }

  protected key(labels: Labels): { key: string; values: string[] } {
    const values = this.labelNames.map((label) => String(labels[label] ?? ""));
    return { key: JSON.stringify(values), values };
  }

  protected entry(labels: Labels, create: () => T): T {
    const { key, values } = this.key(labels);
    let found = this.series.get(key);
    if (!found) {
      found = { values, data: create() };
      this.series.set(key, found);
    }
    return found.data;
  }

  protected header(type: string): string {
    return `# HELP ${this.name} ${escapeHelp(this.help)}\n# TYPE ${this.name} ${type}\n`;
  }

  abstract render(): string;
}

export class Counter extends LabelledMetric<{ value: number }> {
  inc(labels: Labels = {}, amount = 1): void {
    if (!(amount >= 0)) return;
    this.entry(labels, () => ({ value: 0 })).value += amount;
  }

  get(labels: Labels = {}): number {
    return this.series.get(this.key(labels).key)?.data.value ?? 0;
  }

  render(): string {
    let text = this.header("counter");
    for (const { values, data } of this.series.values()) text += `${this.name}${labelText(this.labelNames, values)} ${formatValue(data.value)}\n`;
    return text;
  }
}

export class Gauge extends LabelledMetric<{ value: number }> {
  set(labels: Labels, value: number): void {
    this.entry(labels, () => ({ value: 0 })).value = value;
  }

  render(): string {
    let text = this.header("gauge");
    for (const { values, data } of this.series.values()) text += `${this.name}${labelText(this.labelNames, values)} ${formatValue(data.value)}\n`;
    return text;
  }
}

export class Histogram extends LabelledMetric<{ buckets: number[]; sum: number; count: number }> {
  constructor(name: string, help: string, labelNames: readonly string[], readonly bounds: readonly number[]) {
    super(name, help, labelNames);
    if (labelNames.includes("le")) throw new Error("le is reserved");
  }

  observe(labels: Labels, value: number): void {
    if (!Number.isFinite(value)) return;
    const data = this.entry(labels, () => ({ buckets: this.bounds.map(() => 0), sum: 0, count: 0 }));
    this.bounds.forEach((bound, index) => {
      if (value <= bound) data.buckets[index] += 1;
    });
    data.sum += value;
    data.count += 1;
  }

  render(): string {
    let text = this.header("histogram");
    for (const { values, data } of this.series.values()) {
      this.bounds.forEach((bound, index) => {
        text += `${this.name}_bucket${labelText(this.labelNames, values, ["le", formatValue(bound)])} ${data.buckets[index]}\n`;
      });
      text += `${this.name}_bucket${labelText(this.labelNames, values, ["le", "+Inf"])} ${data.count}\n`;
      text += `${this.name}_sum${labelText(this.labelNames, values)} ${formatValue(data.sum)}\n`;
      text += `${this.name}_count${labelText(this.labelNames, values)} ${data.count}\n`;
    }
    return text;
  }
}

export class Registry {
  private readonly metrics = new Map<string, Metric>();
  private readonly collectors: Array<() => Promise<void> | void> = [];

  register<T extends Metric>(metric: T): T {
    if (this.metrics.has(metric.name)) throw new Error(`metric ${metric.name} is already registered`);
    this.metrics.set(metric.name, metric);
    return metric;
  }

  /** Runs before each scrape, e.g. to refresh gauges from the database. */
  onCollect(collector: () => Promise<void> | void): void {
    this.collectors.push(collector);
  }

  async render(): Promise<string> {
    await Promise.allSettled(this.collectors.map(async (collect) => collect()));
    return [...this.metrics.values()].map((metric) => metric.render()).join("");
  }
}

export const PROMETHEUS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

export const registry = new Registry();

const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const RUN_BUCKETS = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

export const httpRequests = registry.register(new Counter("http_requests_total", "HTTP requests handled", ["method", "route", "status"]));
export const httpDuration = registry.register(
  new Histogram("http_request_duration_seconds", "HTTP request duration in seconds", ["method", "route", "status"], LATENCY_BUCKETS),
);
export const runsStarted = registry.register(new Counter("sdlc_fix_runs_started_total", "Fix runs created and queued"));
export const runsFinished = registry.register(new Counter("sdlc_fix_runs_finished_total", "Fix runs that stopped executing, by outcome", ["status"]));
export const runDuration = registry.register(
  new Histogram("sdlc_fix_run_duration_seconds", "Wall time of fix runs from start to finish", ["status"], RUN_BUCKETS),
);
export const runsRecovered = registry.register(new Counter("sdlc_fix_runs_recovered_total", "Runs failed by recovery after their worker lease expired"));
export const modelTokens = registry.register(
  new Counter("sdlc_model_tokens_total", "Model tokens used, by provider and direction", ["provider", "direction"]),
);
export const modelCalls = registry.register(new Counter("sdlc_model_calls_total", "Model calls, by provider and outcome", ["provider", "outcome"]));
export const chatTurns = registry.register(new Counter("sdlc_chat_turns_total", "Chat turns answered, by outcome", ["outcome"]));
export const jobsProcessed = registry.register(
  new Counter("sdlc_jobs_processed_total", "Background job executions, by kind and outcome (done, retry, dead)", ["kind", "outcome"]),
);
export const jobQueueDepth = registry.register(new Gauge("sdlc_job_queue_depth", "Background jobs by status (queued, running, dead)", ["status"]));
export const activeRuns = registry.register(new Gauge("sdlc_fix_runs_active", "Fix runs queued or executing"));
export const maintenancePurged = registry.register(
  new Counter("sdlc_maintenance_purged_total", "Rows removed by the retention job, by table", ["table"]),
);
const uptime = registry.register(new Gauge("process_uptime_seconds", "Seconds since the process started"));
const memory = registry.register(new Gauge("process_resident_memory_bytes", "Resident memory size in bytes"));
const heap = registry.register(new Gauge("nodejs_heap_used_bytes", "V8 heap used in bytes"));

registry.onCollect(() => {
  uptime.set({}, Math.round(process.uptime()));
  const usage = process.memoryUsage();
  memory.set({}, usage.rss);
  heap.set({}, usage.heapUsed);
});
