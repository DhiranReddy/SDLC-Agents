export class SandboxError extends Error {}
export class SandboxTimeout extends SandboxError {}

export interface SandboxSpec {
  image: string;
  workdir?: string;
  cpu_limit?: number;
  memory_mb?: number;
  pids_limit?: number;
  disk_mb?: number;
  timeout_seconds?: number;
  /** "none" (default) blocks all traffic; "open" allows outbound traffic so dependencies can be installed. */
  network?: "none" | "open";
  /** Internal-only: a browser worker may share an owned preview's isolated loopback network. */
  network_container_id?: string;
  auto_remove?: boolean;
  env?: Record<string, string>;
  labels?: Record<string, string>;
}

export interface CopyOptions {
  /** Top-level or nested directory/file names to skip, e.g. [".git", "node_modules"]. */
  exclude?: string[];
  /** Copy only these repository-relative paths instead of the whole directory. */
  only?: string[];
}

export interface ExecResult {
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_seconds: number;
  ok: boolean;
}

export type SandboxOutputStream = "stdout" | "stderr";

export interface SandboxHandle {
  id: string;
  driver: string;
  workdir: string;
}

export interface SandboxDriver {
  readonly name: string;
  create(spec: SandboxSpec): Promise<SandboxHandle>;
  exec(
    handle: SandboxHandle,
    command: string[],
    options?: {
      timeout_seconds?: number;
      workdir?: string;
      onOutput?: (stream: SandboxOutputStream, chunk: string) => void;
    },
  ): Promise<ExecResult>;
  putDirectory(handle: SandboxHandle, localPath: string, remotePath: string, options?: CopyOptions): Promise<void>;
  getDirectory(handle: SandboxHandle, remotePath: string, localPath: string): Promise<void>;
  destroy(handle: SandboxHandle): Promise<void>;
  /** Resolves to null when the driver can run sandboxes, or the reason it cannot (e.g. Docker is not running). */
  unavailableReason?(): Promise<string | null>;
  close?(): Promise<void>;
}

export function validateSpec(spec: SandboxSpec): Required<Pick<SandboxSpec, "workdir" | "cpu_limit" | "memory_mb" | "pids_limit" | "disk_mb" | "timeout_seconds" | "network" | "env" | "labels">> {
  if (spec.network_container_id && (!/^[0-9a-f]{64}$/.test(spec.network_container_id) || spec.network === "open")) {
    throw new TypeError("network_container_id must identify an isolated Docker container");
  }
  const workdir = spec.workdir ?? "/workspace";
  if (!workdir.startsWith("/") || workdir.includes("\0")) {
    throw new TypeError("workdir must be an absolute POSIX path");
  }
  const network = spec.network ?? "none";
  if (network !== "none" && network !== "open") throw new TypeError(`unsupported sandbox network mode ${JSON.stringify(network)}`);
  return {
    workdir,
    cpu_limit: spec.cpu_limit ?? 2,
    memory_mb: spec.memory_mb ?? 4096,
    pids_limit: spec.pids_limit ?? 1024,
    disk_mb: spec.disk_mb ?? 8192,
    timeout_seconds: spec.timeout_seconds ?? 1800,
    network,
    env: spec.env ?? {},
    labels: spec.labels ?? {},
  };
}
