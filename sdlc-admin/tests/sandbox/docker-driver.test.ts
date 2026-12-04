import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Readable } from "node:stream";
import Docker from "dockerode";
import { extract } from "tar-stream";
import { DockerDriver } from "../../src/sandbox/docker-driver.js";
import type { SandboxHandle } from "../../src/sandbox/base.js";

test("create mounts a writable bounded workdir while keeping the root filesystem read-only", async () => {
  let captured: Docker.ContainerCreateOptions | undefined;
  const container = {
    id: "test-container",
    start: async () => {},
  } as unknown as Docker.Container;
  const docker = {
    getImage: () => ({ inspect: async () => ({}) }),
    createContainer: (options: Docker.ContainerCreateOptions, callback: (error: Error | null, created?: Docker.Container) => void) => {
      captured = options;
      callback(null, container);
    },
  } as unknown as Docker;
  const driver = new DockerDriver(docker);

  await driver.create({ image: "node:22-bookworm", workdir: "/workspace", disk_mb: 64 });

  assert.equal(captured?.HostConfig?.ReadonlyRootfs, true);
  assert.deepEqual(captured?.HostConfig?.Mounts, [{
    Type: "tmpfs",
    Source: "",
    Target: "/workspace",
    TmpfsOptions: { SizeBytes: 64 * 1024 * 1024, Mode: 0o1777 },
  }]);
  assert.deepEqual(captured?.HostConfig?.Tmpfs, { "/tmp": "rw,exec,size=512m,uid=1000,gid=1000" });
});

test("putDirectory writes file sizes into the Docker TAR archive", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "sdlc-docker-driver-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const contents = Buffer.from("archive entry size must match this content");
  await writeFile(path.join(root, "source.txt"), contents);

  const entries: Array<{ name: string; size: number | undefined; contents: Buffer }> = [];
  const container = {
    putArchive(stream: Readable, options: { path: string }): Promise<void> {
      assert.equal(options.path, "/workspace");

      return new Promise<void>((resolve, reject) => {
        const archive = extract();
        archive.on("entry", (header, entry, next) => {
          const chunks: Buffer[] = [];
          entry.on("data", (chunk: unknown) => {
            if (!Buffer.isBuffer(chunk)) {
              reject(new TypeError("TAR archive entry emitted a non-buffer chunk"));
              return;
            }
            chunks.push(chunk);
          });
          entry.on("end", () => {
            entries.push({ name: header.name, size: header.size, contents: Buffer.concat(chunks) });
            next();
          });
        });
        archive.once("error", reject);
        archive.once("finish", resolve);
        stream.once("error", reject);
        stream.pipe(archive);
      });
    },
  };
  const driver = new DockerDriver();
  Object.assign(driver, {
    containers: new Map([["test-container", { container, timeoutSeconds: 30 }]]),
  });
  const handle: SandboxHandle = { id: "test-container", driver: "docker", workdir: "/workspace" };

  await driver.putDirectory(handle, root, "/workspace");

  assert.deepEqual(entries, [{ name: "source.txt", size: contents.length, contents }]);
});
