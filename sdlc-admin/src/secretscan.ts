import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const skipSuffixes = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".pdf", ".zip", ".gz", ".tar",
  ".jar", ".war", ".class", ".woff", ".woff2", ".ttf", ".eot", ".mp4", ".mp3", ".so", ".dylib",
]);
export const MAX_SCAN_BYTES = 1_000_000;

const patterns: Array<[string, RegExp]> = [
  ["private key", /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/],
  ["AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{24,}\b/],
  ["OpenAI API key", /\bsk-proj-[A-Za-z0-9_-]{24,}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Stripe live key", /\bsk_live_[0-9a-zA-Z]{24,}\b/],
  ["Twilio account SID", /\bAC[0-9a-fA-F]{32}\b/],
  ["JSON Web Token", /\bey[A-Za-z0-9_-]{10,}\.ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
];

export interface SecretHit {
  file_path: string;
  line: number;
  kind: string;
}

export function scanText(text: string, filePath = "<text>"): SecretHit[] {
  const hits: SecretHit[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const [kind, pattern] of patterns) {
      if (pattern.test(line)) hits.push({ file_path: filePath, line: index + 1, kind });
    }
  });
  return hits;
}

export async function scanFiles(root: string, files: string[]): Promise<SecretHit[]> {
  const hits: SecretHit[] = [];
  for (const file of files) {
    const target = path.join(root, file);
    if (skipSuffixes.has(path.extname(target).toLowerCase())) continue;
    try {
      if (!(await stat(target)).isFile() || (await stat(target)).size > MAX_SCAN_BYTES) continue;
      const text = await readFile(target, "utf8");
      hits.push(...scanText(text, file));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      if (error instanceof TypeError || error instanceof Error && error.name === "ERR_INVALID_ARG_TYPE") continue;
      throw error;
    }
  }
  return hits;
}
