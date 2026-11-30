import assert from "node:assert/strict";
import test from "node:test";
import { scanText } from "../src/secretscan.js";

test("secret scanner finds self-identifying credentials without echoing them", () => {
  const hit = scanText('key = "AKIAIOSFODNN7EXAMPLE"\n')[0];
  assert.deepEqual(hit, {
    file_path: "<text>",
    line: 1,
    kind: "AWS access key id",
  });
  assert.equal(JSON.stringify(hit).includes("AKIA"), false);
});

test("secret scanner ignores ordinary config and reports exact line", () => {
  assert.deepEqual(scanText('password = "hunter2"\napi_key = os.environ["API_KEY"]'), []);
  const hits = scanText('x = 1\ny = 2\n-----BEGIN OPENSSH PRIVATE KEY-----');
  assert.equal(hits[0]?.line, 3);
});
