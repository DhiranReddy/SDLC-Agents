import Docker from "dockerode";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extract, pack, type Pack } from "tar-stream";
import type { CopyOptions, ExecResult, SandboxDriver, SandboxHandle, SandboxOutputStream, SandboxSpec } from "./base.js";
import { SandboxError, SandboxTimeout, validateSpec } from "./base.js";

interface ContainerRecord {
  container: Docker.Container;
  timeoutSeconds: number;
}

export class DockerDriver implements SandboxDriver {
  readonly name = "docker";
  private readonly docker: Docker;
  private readonly containers = new Map<string, ContainerRecord>();

  constructor(client?: Docker) {
    this.docker = client ?? new Docker();
  }

  async unavailableReason(): Promise<string | null> {
    try {
      await this.docker.ping();
      return null;
    } catch (error) {
      return `Docker is not available: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async create(spec: SandboxSpec): Promise<SandboxHandle> {
    const value = validateSpec(spec);
    await this.ensureImage(spec.image);
    const name = `sdlc-run-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const options: Docker.ContainerCreateOptions = {
      Image: spec.image,
      name,
      Cmd: ["sleep", String(value.timeout_seconds)],
      Tty: false,
      OpenStdin: false,
      WorkingDir: value.workdir,
      Env: Object.entries(value.env).map(([key, item]) => `${key}=${item}`),
      Labels: { app: "agentic-sdlc", ...value.labels },
      User: "1000:1000",
      HostConfig: {
        AutoRemove: spec.auto_remove ?? false,
        NetworkMode: spec.network_container_id ? `container:${spec.network_container_id}` : value.network === "open" ? "bridge" : "none",
        ReadonlyRootfs: true,
        Privileged: false,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
        Mounts: [{
          Type: "tmpfs",
          Source: "",
          Target: value.workdir,
          TmpfsOptions: { SizeBytes: value.disk_mb * 1024 * 1024, Mode: 0o1777 },
        }],
        Tmpfs: { "/tmp": "rw,exec,size=512m,uid=1000,gid=1000" },
        Memory: value.memory_mb * 1024 * 1024,
        NanoCpus: Math.floor(value.cpu_limit * 1_000_000_000),
        PidsLimit: value.pids_limit,
      },
    };
    const container = await new Promise<Docker.Container>((resolve, reject) => {
      this.docker.createContainer(options, (error, created) => {
        if (error) reject(error);
        else if (!created) reject(new Error("Docker returned no container"));
        else resolve(created);
      });
    });
    try {
      await container.start();
    } catch (error) {
      await container.remove({ force: true, v: true }).catch(() => undefined);
      throw new SandboxError(`could not start Docker sandbox: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.containers.set(container.id, { container, timeoutSeconds: value.timeout_seconds });
    return { id: container.id, driver: this.name, workdir: value.workdir };
  }

  async exec(
    handle: SandboxHandle,
    command: string[],
    options: {
      timeout_seconds?: number;
      workdir?: string;
      onOutput?: (stream: SandboxOutputStream, chunk: string) => void;
    } = {},
  ): Promise<ExecResult> {
    if (!Array.isArray(command) || command.length === 0 || command.some((item) => typeof item !== "string")) {
      throw new TypeError("command must be a non-empty argv list");
    }
    const record = this.requireContainer(handle);
    const started = Date.now();
    const timeout = options.timeout_seconds ?? record.timeoutSeconds;
    const exec = await record.container.exec({
      Cmd: command,
      AttachStdout: true,
      AttachStderr: true,
      WorkingDir: options.workdir ?? handle.workdir,
      User: "1000:1000",
    });
    const stream = await exec.start({ hijack: true, stdin: false });
    const output = await new Promise<{ stdout: Buffer; stderr: Buffer; exitCode: number }>((resolve, reject) => {
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const outDecoder = new StringDecoder("utf8");
      const errDecoder = new StringDecoder("utf8");
      const emitOutput = (channel: SandboxOutputStream, chunk: Buffer, decoder: StringDecoder) => {
        const text = decoder.write(chunk);
        if (text) options.onOutput?.(channel, text);
      };
      const timer = setTimeout(() => {
        record.container.kill().catch(() => undefined);
        reject(new SandboxTimeout(`command exceeded ${timeout}s: ${command.slice(0, 5).join(" ")}`));
      }, timeout * 1000);
      stream.on("error", (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
      stream.on("end", async () => {
        clearTimeout(timer);
        try {
          const inspected = await exec.inspect();
          const outTail = outDecoder.end();
          const errTail = errDecoder.end();
          if (outTail) options.onOutput?.("stdout", outTail);
          if (errTail) options.onOutput?.("stderr", errTail);
          resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err), exitCode: inspected.ExitCode ?? -1 });
        } catch (error) {
          reject(error);
        }
      });
      this.docker.modem.demuxStream(
        stream,
        new Writable({
          write: (chunk: Buffer, _encoding, callback) => {
            out.push(Buffer.from(chunk));
            try {
              emitOutput("stdout", chunk, outDecoder);
              callback();
            } catch (error) {
              callback(error instanceof Error ? error : new Error(String(error)));
            }
          },
        }),
        new Writable({
          write: (chunk: Buffer, _encoding, callback) => {
            err.push(Buffer.from(chunk));
            try {
              emitOutput("stderr", chunk, errDecoder);
              callback();
            } catch (error) {
              callback(error instanceof Error ? error : new Error(String(error)));
            }
          },
        }),
      );
    });
    return {
      exit_code: output.exitCode,
      stdout: output.stdout.toString("utf8"),
      stderr: output.stderr.toString("utf8"),
      duration_seconds: (Date.now() - started) / 1000,
      ok: output.exitCode === 0,
    };
  }

  async putDirectory(handle: SandboxHandle, localPath: string, remotePath: string, options: CopyOptions = {}): Promise<void> {
    const root = await realpath(localPath);
    const archive = pack();
    const container = this.requireContainer(handle).container;
    const put = container.putArchive(Readable.from(archive), { path: remotePath });
    const fs = await import("node:fs/promises");
    const exclude = new Set(options.exclude ?? []);
    try {
      await Promise.all([
        put,
        (async () => {
          if (options.only) {
            for (const relative of options.only) {
              const name = relative.replaceAll("\\", "/");
              if (name.startsWith("/") || name.split("/").includes("..")) continue;
              const source = path.join(root, name);
              const info = await lstat(source).catch(() => null);
              if (info?.isFile()) await addFile(archive, source, name, info.mode, info.size);
            }
          } else {
            const entries = await fs.readdir(root, { withFileTypes: true });
            for (const entry of entries) {
              if (exclude.has(entry.name)) continue;
              const source = path.join(root, entry.name);
              const info = await lstat(source);
              if (info.isSymbolicLink()) continue;
              if (info.isDirectory()) {
                archive.entry({ name: entry.name, type: "directory", mode: info.mode }, Buffer.alloc(0));
                await addDirectory(archive, source, entry.name, exclude);
              } else if (info.isFile()) {
                await addFile(archive, source, entry.name, info.mode, info.size);
              }
            }
          }
          archive.finalize();
        })(),
      ]);
    } catch (error) {
      archive.destroy(error instanceof Error ? error : undefined);
      throw new SandboxError(`could not copy directory into sandbox: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async getDirectory(handle: SandboxHandle, remotePath: string, localPath: string): Promise<void> {
    const destination = path.resolve(localPath);
    await mkdir(destination, { recursive: true });
    const stream = await this.requireContainer(handle).container.getArchive({ path: remotePath });
    const extractor = extract();
    const root = await realpath(destination);
    extractor.on("entry", (header, entry, next) => {
      const name = header.name.replaceAll("\\", "/");
      const target = path.resolve(root, name);
      if (
        name.startsWith("/") ||
        name.split("/").includes("..") ||
        !(target === root || target.startsWith(`${root}${path.sep}`)) ||
        (header.type !== "file" && header.type !== "directory")
      ) {
        entry.resume();
        next(new SandboxError(`unsafe archive entry refused: ${name}`));
        return;
      }
      void (async () => {
        if (header.type === "directory") {
          await mkdir(target, { recursive: true });
          entry.resume();
        } else {
          await mkdir(path.dirname(target), { recursive: true });
          await pipeline(entry, createWriteStream(target, { mode: header.mode }));
        }
        next();
      })().catch(next);
    });
    await pipeline(stream, extractor);
  }

  async destroy(handle: SandboxHandle): Promise<void> {
    const record = this.containers.get(handle.id);
    if (!record) return;
    try {
      await record.container.remove({ force: true, v: true });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status !== 404) throw new SandboxError(`could not remove sandbox ${handle.id}: ${String(error)}`);
    } finally {
      this.containers.delete(handle.id);
    }

  }

  async attach(handle: SandboxHandle, labels: Record<string, string>, timeoutSeconds: number): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(handle.id) || handle.driver !== this.name) throw new SandboxError("Invalid persisted sandbox handle");
    const container = this.docker.getContainer(handle.id);
    const info = await container.inspect();
    if (info.Config.Labels?.app !== "agentic-sdlc" || Object.entries(labels).some(([key, value]) => info.Config.Labels?.[key] !== value)) {
      throw new SandboxError("Sandbox ownership labels do not match");
    }
    this.containers.set(handle.id, { container, timeoutSeconds });
  }

  async close(): Promise<void> {
    for (const [id] of this.containers) await this.destroy({ id, driver: this.name, workdir: "/workspace" });
  }

  private async ensureImage(image: string): Promise<void> {
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 404) {
        throw new SandboxError(`Docker is not available: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    try {
      const stream = await this.docker.pull(image);
      await new Promise<void>((resolve, reject) => {
        this.docker.modem.followProgress(stream, (error: Error | null) => (error ? reject(error) : resolve()));
      });
    } catch (error) {
      throw new SandboxError(`could not pull sandbox image ${image}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private requireContainer(handle: SandboxHandle): ContainerRecord {
    if (handle.driver !== this.name) throw new SandboxError(`handle belongs to ${handle.driver}, not ${this.name}`);
    const container = this.containers.get(handle.id);
    if (!container) throw new SandboxError(`unknown sandbox ${handle.id}`);
    return container;
  }
}

async function addDirectory(archive: Pack, directory: string, prefix: string, exclude: Set<string>): Promise<void> {
  const fs = await import("node:fs/promises");
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (exclude.has(entry.name)) continue;
    const source = path.join(directory, entry.name);
    const info = await lstat(source);
    if (info.isSymbolicLink()) continue;
    const name = path.posix.join(prefix, entry.name);
    if (info.isDirectory()) {
      archive.entry({ name, type: "directory", mode: info.mode }, Buffer.alloc(0));
      await addDirectory(archive, source, name, exclude);
    } else if (info.isFile()) {
      await addFile(archive, source, name, info.mode, info.size);
    }
  }
}

async function addFile(archive: Pack, source: string, name: string, mode: number, size: number): Promise<void> {
  const entry = archive.entry({ name, type: "file", mode, size });
  await pipeline(createReadStream(source), entry);
}
