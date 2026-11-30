import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { inTransaction, pool, type Queryable } from "./db.js";
import { settings } from "./config.js";

const redis = new Redis(settings.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
redis.on("error", (error) => console.warn("Redis connection error:", error.message));

export interface RunEvent {
  id: string;
  run_id: string;
  seq: number;
  node: string;
  level: string;
  message: string;
  data: Record<string, unknown> | null;
  created_at: Date | string;
}

class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(value: T): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.values.push(value);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

export async function publishEvent(
  runId: string,
  node: string,
  message: string,
  options: { level?: string; data?: Record<string, unknown> | null } = {},
): Promise<RunEvent> {
  const event = await inTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [runId]);
    const result = await client.query<RunEvent>(
      `INSERT INTO run_events (id, run_id, seq, node, level, message, data)
       SELECT $1, $2, COALESCE(MAX(seq), 0) + 1, $3, $4, $5, $6
       FROM run_events WHERE run_id = $2
       RETURNING id, run_id, seq, node, level, message, data, created_at`,
      [randomUUID(), runId, node, options.level ?? "info", message, options.data ?? null],
    );
    return result.rows[0];
  });

  try {
    await redis.publish(channel(runId), JSON.stringify({
      seq: event.seq,
      node: event.node,
      level: event.level,
      message: event.message,
      data: event.data,
    }));
  } catch (error) {
    console.warn(`Redis publish failed for run ${runId}, seq ${event.seq}; event persisted`, error);
  }
  return event;
}

export async function replayEvents(
  queryable: Queryable,
  runId: string,
  afterSeq = 0,
): Promise<RunEvent[]> {
  const result = await queryable.query<RunEvent>(
    `SELECT id, run_id, seq, node, level, message, data, created_at
     FROM run_events WHERE run_id = $1 AND seq > $2 ORDER BY seq`,
    [runId, afterSeq],
  );
  return result.rows;
}

export async function openEventSubscription(runId: string): Promise<{
  events: AsyncIterable<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const subscriber = redis.duplicate({ lazyConnect: true, maxRetriesPerRequest: 1 });
  subscriber.on("error", (error) => console.warn("Redis subscriber error:", error.message));
  const queue = new AsyncQueue<Record<string, unknown>>();
  subscriber.on("message", (topic, raw) => {
    if (topic !== channel(runId)) return;
    try {
      const payload: unknown = JSON.parse(raw);
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        queue.push(payload as Record<string, unknown>);
      }
    } catch (error) {
      console.warn("Ignoring malformed run event from Redis", error);
    }
  });
  await subscriber.subscribe(channel(runId));
  return {
    events: queue,
    close: async () => {
      queue.close();
      await subscriber.unsubscribe(channel(runId));
      subscriber.disconnect();
    },
  };
}

function channel(runId: string): string {
  return `run:${runId}:events`;
}

export async function closeRedis(): Promise<void> {
  await redis.quit().catch(() => redis.disconnect());
}

export async function redisPing(): Promise<void> {
  if (redis.status === "wait") await redis.connect();
  await redis.ping();
}

export async function databasePing(): Promise<void> {
  await pool.query("SELECT 1");
}
