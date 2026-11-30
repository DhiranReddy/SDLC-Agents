import type { SandboxDriver } from "./base.js";
import { DockerDriver } from "./docker-driver.js";
import { FlyMachinesDriver } from "./fly-driver.js";

export * from "./base.js";
export { DockerDriver } from "./docker-driver.js";
export { FlyMachinesDriver } from "./fly-driver.js";

export function getDriver(
  kind: string,
  options: { flyApiToken?: string; flyAppName?: string; flyRegion?: string } = {},
): SandboxDriver {
  if (kind === "docker") return new DockerDriver();
  if (kind === "fly") {
    if (!options.flyApiToken || !options.flyAppName) {
      throw new Error("the fly driver needs FLY_API_TOKEN and FLY_APP_NAME");
    }
    return new FlyMachinesDriver(options.flyApiToken, options.flyAppName, options.flyRegion);
  }
  throw new Error(`unknown sandbox driver ${JSON.stringify(kind)}`);
}
