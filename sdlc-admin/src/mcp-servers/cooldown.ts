/**
 * Remembers external MCP servers that failed to connect so chat turns skip them for a while instead of
 * waiting out the connect timeout on every message. The wait doubles with each consecutive failure.
 * Kept in process memory: a restart simply retries everything once.
 */
export const COOLDOWN_BASE_MS = 60_000;
export const COOLDOWN_MAX_MS = 15 * 60_000;

interface Entry {
  failures: number;
  until: number;
  error: string;
}

export class ConnectCooldown {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The last error and when the next retry is allowed, or null when the server may be tried now. */
  blocked(id: string): { error: string; retryAt: Date } | null {
    const entry = this.entries.get(id);
    if (!entry || entry.until <= this.now()) return null;
    return { error: entry.error, retryAt: new Date(entry.until) };
  }

  failed(id: string, error: string): void {
    const failures = (this.entries.get(id)?.failures ?? 0) + 1;
    const wait = Math.min(COOLDOWN_BASE_MS * 2 ** (failures - 1), COOLDOWN_MAX_MS);
    this.entries.set(id, { failures, until: this.now() + wait, error });
  }

  clear(id: string): void {
    this.entries.delete(id);
  }
}

export const connectCooldown = new ConnectCooldown();
