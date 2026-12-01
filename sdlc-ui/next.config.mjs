import path from "node:path";
import { fileURLToPath } from "node:url";

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const isDev = process.env.NODE_ENV !== "production";

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

// Next.js (without nonces) and next-themes rely on inline scripts; Radix and Next set inline styles.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // Avatars come from GitHub/Google; chat attachments are shown from blob: URLs.
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // The API (JSON and the chat's Server-Sent Events); websockets for hot reload in development.
  `connect-src 'self' ${originOf(apiUrl)}${isDev ? " ws: wss:" : ""}`.trim(),
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // A separate build directory (e.g. NEXT_DIST_DIR=.next-build) lets `next build` run alongside `next dev`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Self-contained server bundle for the Docker image (sdlc-ui/Dockerfile).
  output: "standalone",
  // Keep the dev-only Next.js badge clear of the sidebar's bottom-left controls.
  devIndicators: { position: "bottom-right" },
  // Pin the monorepo root so a stray lockfile higher up the tree is not picked as the workspace root.
  outputFileTracingRoot: path.join(path.dirname(fileURLToPath(import.meta.url)), ".."),
  env: {
    NEXT_PUBLIC_API_URL: apiUrl,
    NEXT_PUBLIC_DEV_USER: process.env.NEXT_PUBLIC_DEV_USER ?? "dev@example.com",
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
