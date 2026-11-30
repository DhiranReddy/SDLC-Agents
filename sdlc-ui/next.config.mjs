import path from "node:path";
import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A separate build directory (e.g. NEXT_DIST_DIR=.next-build) lets `next build` run alongside `next dev`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Self-contained server bundle for the Docker image (sdlc-ui/Dockerfile).
  output: "standalone",
  // Keep the dev-only Next.js badge clear of the sidebar's bottom-left controls.
  devIndicators: { position: "bottom-right" },
  // Pin the monorepo root so a stray lockfile higher up the tree is not picked as the workspace root.
  outputFileTracingRoot: path.join(path.dirname(fileURLToPath(import.meta.url)), ".."),
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000",
    NEXT_PUBLIC_DEV_USER: process.env.NEXT_PUBLIC_DEV_USER ?? "dev@example.com",
  },
};

export default nextConfig;
