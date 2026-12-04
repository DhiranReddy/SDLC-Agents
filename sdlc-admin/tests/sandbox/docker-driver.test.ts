import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Readable } from "node:stream";
import { extract } from "tar-stream";
import { DockerDriver } from "../../src/sandbox/docker-driver.js";
import type { SandboxHandle } from "../../src/sandbox/base.js";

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
