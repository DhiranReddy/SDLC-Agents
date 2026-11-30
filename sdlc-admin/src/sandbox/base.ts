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
  allow_network?: boolean;
  egress_allowlist?: string[];
  env?: Record<string, string>;
  labels?: Record<string, string>;
}

export interface ExecResult {
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_seconds: number;
  ok: boolean;
}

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
    options?: { timeout_seconds?: number; workdir?: string },
  ): Promise<ExecResult>;
  putDirectory(handle: SandboxHandle, localPath: string, remotePath: string): Promise<void>;
  getDirectory(handle: SandboxHandle, remotePath: string, localPath: string): Promise<void>;
  destroy(handle: SandboxHandle): Promise<void>;
  close?(): Promise<void>;
}

export function validateSpec(spec: SandboxSpec): Required<Pick<SandboxSpec, "workdir" | "cpu_limit" | "memory_mb" | "pids_limit" | "disk_mb" | "timeout_seconds" | "allow_network" | "egress_allowlist" | "env" | "labels">> {
  const workdir = spec.workdir ?? "/workspace";
  if (!workdir.startsWith("/") || workdir.includes("\0")) {
    throw new TypeError("workdir must be an absolute POSIX path");
  }
  const allowNetwork = spec.allow_network ?? false;
  const allowlist = spec.egress_allowlist ?? [];
  if (allowNetwork && allowlist.length === 0) {
    throw new TypeError("allow_network=true requires a non-empty egress_allowlist; unrestricted egress is not permitted");
  }
  return {
    workdir,
    cpu_limit: spec.cpu_limit ?? 2,
    memory_mb: spec.memory_mb ?? 4096,
    pids_limit: spec.pids_limit ?? 512,
    disk_mb: spec.disk_mb ?? 8192,
    timeout_seconds: spec.timeout_seconds ?? 1800,
    allow_network: allowNetwork,
    egress_allowlist: allowlist,
    env: spec.env ?? {},
    labels: spec.labels ?? {},
  };
}
