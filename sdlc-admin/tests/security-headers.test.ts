import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { settings } from "../src/config.js";
import { buildApp } from "../src/main.js";
import { allowedOrigins, corsProblems, registerSecurityHeaders, securityHeaders } from "../src/security-headers.js";

test("API responses carry security headers, including errors and docs, and bodies over the default limit are refused", async () => {
  const app = buildApp();
  try {
    for (const url of ["/health", "/auth/me", "/no-such-route"]) {
      const response = await app.inject({ method: "GET", url });
      assert.equal(response.headers["x-content-type-options"], "nosniff", url);
      assert.equal(response.headers["x-frame-options"], "DENY", url);
      assert.equal(response.headers["referrer-policy"], "no-referrer", url);
      assert.match(String(response.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/, url);
    }
    const docs = await app.inject({ method: "GET", url: "/docs/json" });
    assert.equal(docs.headers["content-security-policy"], undefined);
    assert.equal(docs.headers["x-frame-options"], "DENY");

    const tooLarge = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ email: "a@b.c", password: "x".repeat(settings.API_BODY_LIMIT_KB * 1024) }),
    });
    assert.equal(tooLarge.statusCode, 413);
  } finally {
    await app.close();
  }
});

test("security headers add HSTS outside development; production requires an explicit https CORS allowlist", () => {
  assert.equal(securityHeaders("/health", "development")["Strict-Transport-Security"], undefined);
  assert.match(securityHeaders("/health", "production")["Strict-Transport-Security"], /max-age=31536000/);
  assert.deepEqual(corsProblems("development", undefined, ["http://localhost:3000"]), []);
  assert.match(corsProblems("production", undefined, ["http://localhost:3000"])[0], /must list the UI origin/);
  assert.match(corsProblems("production", "*", ["*"])[0], /wildcards/);
  assert.match(corsProblems("production", "https://*.example.com", ["https://*.example.com"])[0], /wildcards/);
  assert.match(corsProblems("production", "http://app.example.com", ["http://app.example.com"])[0], /https/);
  assert.deepEqual(corsProblems("production", "https://app.example.com", ["https://app.example.com"]), []);
});
test("hijacked streaming replies (SSE) still forward the security headers", async () => {
  const app = Fastify();
  registerSecurityHeaders(app, "production");
  app.get("/stream", async (_request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { ...(reply.getHeaders() as Record<string, string>), "Content-Type": "text/event-stream" });
    reply.raw.write("event: done\ndata: {}\n\n");
    reply.raw.end();
  });
  try {
    const response = await app.inject({ method: "GET", url: "/stream" });
    assert.equal(response.headers["content-type"], "text/event-stream");
    assert.equal(response.headers["x-content-type-options"], "nosniff");
    assert.match(String(response.headers["strict-transport-security"]), /max-age/);
    assert.equal(response.body, "event: done\ndata: {}\n\n");
  } finally {
    await app.close();
  }
});
test("development accepts the configured origins plus localhost:3000-3009; production only the configured ones", () => {
  const dev = allowedOrigins("development", ["http://localhost:3000"]);
  assert.ok(dev.includes("http://localhost:3005") && dev.includes("http://localhost:3009") && dev.includes("http://127.0.0.1:3001"));
  assert.ok(!dev.includes("http://localhost:3010"));
  assert.deepEqual(allowedOrigins("production", ["https://app.example.com"]), ["https://app.example.com"]);
});