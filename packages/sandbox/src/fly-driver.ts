import type { ExecResult, SandboxDriver, SandboxHandle, SandboxSpec } from "./base.js";

const notImplemented = "FlyMachinesDriver is not implemented yet; use DockerDriver locally.";

export class FlyMachinesDriver implements SandboxDriver {
  readonly name = "fly";

  constructor(
    readonly apiToken: string,
    readonly appName: string,
    readonly region = "iad",
  ) {}

  async create(_spec: SandboxSpec): Promise<SandboxHandle> {
    throw new Error(notImplemented);
  }

  async exec(
    _handle: SandboxHandle,
    _command: string[],
    _options?: { timeout_seconds?: number; workdir?: string },
  ): Promise<ExecResult> {
    throw new Error(notImplemented);
  }

  async putDirectory(_handle: SandboxHandle, _localPath: string, _remotePath: string): Promise<void> {
    throw new Error(notImplemented);
  }

  async getDirectory(_handle: SandboxHandle, _remotePath: string, _localPath: string): Promise<void> {
    throw new Error(notImplemented);
  }

  async destroy(_handle: SandboxHandle): Promise<void> {
    throw new Error(notImplemented);
  }
}
