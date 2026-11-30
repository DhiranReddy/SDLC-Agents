import assert from "node:assert/strict";
import test from "node:test";
import { validateSpec } from "./base.js";
import { DockerDriver } from "./docker-driver.js";

test("sandbox defaults to an isolated network and fixed resource bounds", () => {
  const spec = validateSpec({ image: "node:22-bookworm" });
  assert.equal(spec.workdir, "/workspace");
  assert.equal(spec.allow_network, false);
  assert.equal(spec.cpu_limit, 2);
});

test("Docker refuses network access until allowlisted egress is enforceable", async () => {
  const driver = new DockerDriver();
  await assert.rejects(
    driver.create({ image: "node:22-bookworm", allow_network: true, egress_allowlist: ["github.com"] }),
    /cannot enforce an egress allowlist/,
  );
});

test("sandbox refuses relative workdirs and unrestricted egress", () => {
  assert.throws(() => validateSpec({ image: "x", workdir: "workspace" }), /absolute POSIX path/);
  assert.throws(
    () => validateSpec({ image: "x", allow_network: true }),
    /non-empty egress_allowlist/,
  );
});
