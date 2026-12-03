import Docker from "dockerode";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { settings } from "../config.js";
import { AppError } from "../errors.js";
import { DockerDriver, type SandboxHandle } from "../sandbox/index.js";
import { sandboxScript, type RunConfig } from "../toolchain.js";
import { browserScript } from "./browser-script.js";
import { trackedFiles } from "../repo.js";
import { scanFiles } from "../secretscan.js";

const require = createRequire(import.meta.url);
const responseSchema = z.object({
  status: z.number().int().min(100).max(599),
  type: z.string().max(200), location: z.string().max(2000).optional(), body: z.string().max(1_500_000),
});
export type PreviewResponse = z.infer<typeof responseSchema>;
export const browserResultSchema = z.object({
  path: z.string(), origin: z.string(),
  viewports: z.array(z.object({
    name: z.string(), width: z.number(), height: z.number(), http_status: z.number().nullable(),
    console_errors: z.array(z.string()), blocked_origins: z.array(z.string()), horizontal_overflow: z.boolean(),
    violations: z.array(z.object({ id: z.string(), impact: z.string().nullable(), description: z.string(), nodes: z.number() })),
  })).length(2),
  screenshots: z.array(z.object({ name: z.string(), data: z.string().max(2_800_000) })).length(2),
});
export type BrowserResult = z.infer<typeof browserResultSchema>;
export interface PreviewEngine {
  unavailableReason(): Promise<string | null>;
  create(root: string, config: RunConfig, input: { command: string; port: number; ttl: number; previewId: string; runId: string },
    onCreated: (id: string) => Promise<void>): Promise<string>;
  destroy(id: string, previewId: string): Promise<void>;
  request(id: string, previewId: string, port: number, resource: string, method: "GET" | "HEAD"): Promise<PreviewResponse>;
  verify(id: string, previewId: string, port: number, resource: string): Promise<BrowserResult>;
}
const httpScript = String.raw`
const http=require('node:http');
const input=JSON.parse(process.argv[1]);
const request=http.request({hostname:'127.0.0.1',port:input.port,path:input.path,method:input.method,headers:{'accept-encoding':'identity'}},response=>{
 let size=0;const chunks=[];
 response.on('data',chunk=>{size+=chunk.length;if(size>1048576){request.destroy(Error('Preview response exceeds 1 MiB'));return;}chunks.push(chunk);});
 response.on('end',()=>{
  if(response.headers['content-encoding']&&response.headers['content-encoding']!=='identity'){process.stderr.write('Compressed preview responses are unsupported');process.exitCode=1;return;}
  process.stdout.write(JSON.stringify({status:response.statusCode,type:response.headers['content-type']||'application/octet-stream',
   location:response.headers.location,body:Buffer.concat(chunks).toString('base64')}));
 });
});
request.setTimeout(5000,()=>request.destroy(Error('Preview request timed out')));
request.on('error',error=>{process.stderr.write(String(error.message));process.exitCode=1;});
request.end();
`;

export class DockerPreviewEngine implements PreviewEngine {
  private readonly docker = new Docker();
  private readonly driver = new DockerDriver(this.docker);
  unavailableReason() { return this.driver.unavailableReason(); }
  private async owned(id: string, previewId: string): Promise<SandboxHandle> {
    const handle = { id, driver: "docker", workdir: "/workspace" };
    await this.driver.attach(handle, { preview_id: previewId }, 15);
    return handle;
  }
  async create(root: string, config: RunConfig, input: { command: string; port: number; ttl: number; previewId: string; runId: string },
    onCreated: (id: string) => Promise<void>): Promise<string> {
    const files = (await trackedFiles(root)).filter((file) => !file.split("/").some((part) =>
      /^\.env(?:\.|$)|^\.(?:npmrc|pypirc|git)$|(?:^|[._-])(?:credentials|secrets)(?:[._-]|$)|\.(?:pem|key)$/i.test(part)));
    if ((await scanFiles(root, files)).length) throw new AppError(412, "Preview source contains recognizable credentials; remove them before executing repository code");
    const handle = await this.driver.create({
      image: config.image, timeout_seconds: input.ttl, cpu_limit: settings.SANDBOX_CPU_LIMIT,
      memory_mb: settings.SANDBOX_MEMORY_MB, disk_mb: settings.SANDBOX_DISK_MB,
      network: config.install ? settings.SANDBOX_NETWORK : "none",
      labels: { preview_id: input.previewId, run_id: input.runId },
      auto_remove: true,
    });
    try {
      await onCreated(handle.id);
      await this.driver.putDirectory(handle, root, "/workspace", { only: files });
      if (config.install) {
        const installed = await this.driver.exec(handle, ["sh", "-lc", sandboxScript(config, config.install)], { timeout_seconds: Math.min(600, input.ttl) });
        if (!installed.ok) throw new AppError(412, "Preview dependency installation failed; check the configured install command and network policy");
      }
      const info = await this.docker.getContainer(handle.id).inspect();
      for (const network of Object.keys(info.NetworkSettings.Networks ?? {})) {
        if (network !== "none") await this.docker.getNetwork(network).disconnect({ Container: handle.id });
      }
      const server = await this.docker.getContainer(handle.id).exec({
        Cmd: ["sh", "-lc", sandboxScript(config, `${input.command} > /tmp/preview.log 2>&1`)],
        User: "1000:1000", AttachStdout: false, AttachStderr: false, WorkingDir: "/workspace",
      });
      await server.start({ Detach: true });
      let lastError = "";
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          await this.request(handle.id, input.previewId, input.port, "/", "GET");
          return handle.id;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      throw new AppError(412, `Preview did not become reachable. The runtime image must include Node.js and serve the approved port. ${lastError.slice(0, 300)}`);
    } catch (error) {
      await this.driver.destroy(handle);
      throw error;
    }
  }
  async destroy(id: string, previewId: string): Promise<void> {
    try { await this.driver.destroy(await this.owned(id, previewId)); }
    catch (error) {
      if (typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404) return;
      throw error;
    }
  }
  async request(id: string, previewId: string, port: number, resource: string, method: "GET" | "HEAD"): Promise<PreviewResponse> {
    const handle = await this.owned(id, previewId);
    const result = await this.driver.exec(handle, ["node", "-e", httpScript, JSON.stringify({ port, path: resource, method })], { timeout_seconds: 10 });
    if (!result.ok) throw new AppError(502, "Isolated preview is not reachable or returned an oversized/unsupported response");
    const parsed = responseSchema.safeParse(JSON.parse(result.stdout));
    if (!parsed.success) throw new AppError(502, "Invalid isolated preview response");
    return parsed.data;
  }
  async verify(id: string, previewId: string, port: number, resource: string): Promise<BrowserResult> {
    await this.owned(id, previewId);
    const core = path.dirname(require.resolve("playwright-core/package.json"));
    const axe = path.dirname(require.resolve("axe-core/package.json"));
    const version = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) }).parse(require("playwright-core/package.json")).version;
    const worker = await this.driver.create({
      image: `mcr.microsoft.com/playwright:v${version}-noble`, timeout_seconds: 120,
      network: "none", network_container_id: id, memory_mb: 2048, cpu_limit: 2, disk_mb: 256,
      labels: { browser_preview_id: previewId },
      auto_remove: true,
    });
    const temporary = await mkdtemp(path.join(os.tmpdir(), "sdlc-browser-tools-"));
    try {
      await this.driver.exec(worker, ["mkdir", "-p", "/workspace/tools/playwright"]);
      await this.driver.putDirectory(worker, core, "/workspace/tools/playwright");
      await this.driver.putDirectory(worker, axe, "/workspace/tools", { only: ["axe.min.js"] });
      await writeFile(path.join(temporary, "verify.cjs"), browserScript);
      await this.driver.putDirectory(worker, temporary, "/workspace/tools");
      const result = await this.driver.exec(worker, ["node", "/workspace/tools/verify.cjs", JSON.stringify({ port, path: resource })], { timeout_seconds: 90 });
      if (!result.ok) throw new AppError(502, "Browser verification could not complete; ensure the matching Playwright worker image is available and the preview can boot");
      return browserResultSchema.parse(JSON.parse(result.stdout));
    } finally {
      await this.driver.destroy(worker);
      await rm(temporary, { recursive: true, force: true });
    }
  }
}
