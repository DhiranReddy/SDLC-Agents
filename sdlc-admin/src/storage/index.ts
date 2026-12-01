import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { settings } from "../config.js";

/** Where chat attachments (and later other blobs) are kept. Keys are relative paths such as `chat/<session>/<uuid>`. */
export interface BlobStorage {
  readonly driver: string;
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Removes a blob; succeeds when it is already gone. */
  delete(key: string): Promise<void>;
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]*(\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;

export function checkKey(key: string): string {
  if (key.length > 512 || !SAFE_KEY.test(key) || key.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`invalid storage key ${JSON.stringify(key)}`);
  }
  return key;
}

export class LocalDiskStorage implements BlobStorage {
  readonly driver = "local";
  readonly root: string;

  constructor(directory: string) {
    this.root = path.resolve(directory);
  }

  private file(key: string): string {
    const file = path.resolve(this.root, ...checkKey(key).split("/"));
    if (!file.startsWith(this.root + path.sep)) throw new Error("storage key escapes the storage directory");
    return file;
  }

  async put(key: string, data: Buffer, _contentType?: string): Promise<void> {
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data, { mode: 0o600 });
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.file(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.file(key), { force: true });
  }
}

/** Azure Blob Storage over its REST API, authorised by a container SAS URL (sp=rcwd). */
export class AzureBlobStorage implements BlobStorage {
  readonly driver = "azure";
  private readonly container: URL;

  constructor(containerSasUrl: string, private readonly fetchImpl: typeof fetch = fetch) {
    this.container = new URL(containerSasUrl);
    if (this.container.protocol !== "https:" && this.container.hostname !== "127.0.0.1" && this.container.hostname !== "localhost") {
      throw new Error("STORAGE_AZURE_CONTAINER_SAS_URL must use https");
    }
  }

  private url(key: string): string {
    const url = new URL(this.container.toString());
    url.pathname = `${url.pathname.replace(/\/$/, "")}/${checkKey(key).split("/").map(encodeURIComponent).join("/")}`;
    return url.toString();
  }

  private async request(method: string, key: string, init: { body?: Buffer; headers?: Record<string, string> } = {}): Promise<Response> {
    return this.fetchImpl(this.url(key), {
      method,
      headers: { "x-ms-version": "2023-11-03", ...init.headers },
      body: init.body ? new Uint8Array(init.body) : undefined,
    });
  }

  private static async fail(action: string, response: Response): Promise<never> {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`Azure Blob ${action} failed (${response.status}): ${detail}`);
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const response = await this.request("PUT", key, {
      body: data,
      headers: { "x-ms-blob-type": "BlockBlob", "content-type": contentType },
    });
    if (!response.ok) await AzureBlobStorage.fail("upload", response);
  }

  async get(key: string): Promise<Buffer> {
    const response = await this.request("GET", key);
    if (!response.ok) await AzureBlobStorage.fail("download", response);
    return Buffer.from(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const response = await this.request("DELETE", key);
    if (!response.ok && response.status !== 404) await AzureBlobStorage.fail("delete", response);
  }
}

export function createStorage(config = settings): BlobStorage {
  if (config.STORAGE_DRIVER === "azure") {
    if (!config.STORAGE_AZURE_CONTAINER_SAS_URL) throw new Error("storage.azure_container_sas_url is required when storage.driver is azure");
    return new AzureBlobStorage(config.STORAGE_AZURE_CONTAINER_SAS_URL);
  }
  return new LocalDiskStorage(config.STORAGE_LOCAL_DIR);
}

let current: BlobStorage | null = null;

export function storage(): BlobStorage {
  current ??= createStorage();
  return current;
}

/** Swaps the storage backend (tests). */
export function setStorage(next: BlobStorage | null): void {
  current = next;
}
