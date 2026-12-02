import assert from "node:assert/strict";
import test from "node:test";
import { applyOverrides, detectToolchain, keepOverrides, refineToolchain, sandboxScript } from "../src/toolchain.js";

const reader = (files: Record<string, string>) => async (path: string) => files[path] ?? null;

test("the requested languages map to the right sandbox toolchain", () => {
  const cases: Array<[string[], string, string, string | null]> = [
    [["requirements.txt", "app/main.py", "tests/test_main.py"], "python", "python:3.12-bookworm", "python -m pytest -q"],
    [["package.json", "package-lock.json", "src/App.tsx"], "node", "node:22-bookworm", "npm run test --if-present"],
    [["package.json", "angular.json", "src/app/app.component.ts"], "angular", "node:22-bookworm", "npm run test --if-present"],
    [["pom.xml", "mvnw", "src/main/java/App.java"], "java-maven", "maven:3.9-eclipse-temurin-21", "sh ./mvnw -B test"],
    [["build.gradle.kts", "gradlew", "src/main/kotlin/App.kt"], "java-gradle", "gradle:8-jdk21", "sh ./gradlew --no-daemon test"],
    [["composer.json", "artisan", "app/Http/Kernel.php"], "php", "composer:2", "php artisan test"],
    [["CMakeLists.txt", "src/main.cpp", "src/util.h"], "cmake", "gcc:14", "ctest --test-dir /tmp/home/build --output-on-failure"],
    [["Makefile", "main.c"], "make", "gcc:14", "make test"],
    [["Shop.sln", "Shop.Api/Shop.Api.csproj", "Shop.Api/Program.cs"], "dotnet", "mcr.microsoft.com/dotnet/sdk:8.0", "dotnet test --no-build"],
    [["index.html", "css/site.css", "js/site.js"], "static-web", "node:22-bookworm", null],
  ];
  for (const [files, stack, image, testCommand] of cases) {
    const config = detectToolchain(files);
    assert.equal(config.stack, stack, files.join(","));
    assert.equal(config.image, image, stack);
    assert.equal(config.test, testCommand, stack);
  }
});

test("monorepos use the shallowest project directory", () => {
  const config = detectToolchain(["README.md", "backend/pom.xml", "backend/src/App.java", "frontend/package.json", "frontend/web/package.json"]);
  assert.equal(config.stack, "java-maven");
  assert.equal(config.working_dir, "backend");
});

test("file contents pick SDK versions, Angular headless Chrome and real npm scripts", async () => {
  const dotnet = await refineToolchain(detectToolchain(["Api/Api.csproj"]), reader({ "Api/Api.csproj": "<TargetFramework>net9.0</TargetFramework>" }), ["Api/Api.csproj"]);
  assert.equal(dotnet.image, "mcr.microsoft.com/dotnet/sdk:9.0");

  const legacy = await refineToolchain(detectToolchain(["Old/Old.csproj"]), reader({ "Old/Old.csproj": "<TargetFrameworkVersion>v4.8</TargetFrameworkVersion>" }), ["Old/Old.csproj"]);
  assert.match(legacy.notes.join(" "), /\.NET Framework/);

  const java = await refineToolchain(detectToolchain(["pom.xml"]), reader({ "pom.xml": "<properties><java.version>17</java.version></properties>" }), ["pom.xml"]);
  assert.equal(java.image, "maven:3.9-eclipse-temurin-17");

  const angularFiles = ["package.json", "angular.json"];
  const angular = await refineToolchain(detectToolchain(angularFiles), reader({
    "package.json": JSON.stringify({ scripts: { test: "ng test", build: "ng build" }, dependencies: { "@angular/core": "^18" }, devDependencies: { karma: "^6" } }),
    "angular.json": JSON.stringify({ projects: { web: { architect: { test: { builder: "@angular-devkit/build-angular:karma" } } } } }),
  }), angularFiles);
  assert.equal(angular.test, "npx ng test --watch=false --browsers=ChromeHeadless");
  assert.equal(angular.image, "cimg/node:lts-browsers");
  assert.equal(angular.lint, null);
  assert.match(sandboxScript(angular, angular.test ?? ""), /--no-sandbox/);

  const react = await refineToolchain(detectToolchain(["package.json"]), reader({ "package.json": JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } }) }), ["package.json"]);
  assert.equal(react.test, null);
});

test("user overrides survive re-detection after cloning", () => {
  const saved = applyOverrides(detectToolchain(["package.json"]), { test: "npx vitest run", image: "node:20-bookworm" });
  const redetected = keepOverrides(detectToolchain(["package.json", "yarn.lock"]), saved);
  assert.equal(redetected.test, "npx vitest run");
  assert.equal(redetected.image, "node:20-bookworm");
  assert.match(redetected.install ?? "", /yarn install/);
});

test("refinement preserves explicitly configured commands, working directory and image", async () => {
  const saved = applyOverrides(detectToolchain(["package.json"]), {
    working_dir: "web",
    image: "node:24-bookworm",
    test: "npx vitest run",
    lint: "npx eslint src",
    build: null,
  });
  const refined = await refineToolchain(saved, reader({
    "web/package.json": JSON.stringify({ scripts: { build: "vite build" } }),
  }), ["web/package.json"]);
  assert.equal(refined.image, "node:24-bookworm");
  assert.equal(refined.working_dir, "web");
  assert.equal(refined.test, "npx vitest run");
  assert.equal(refined.lint, "npx eslint src");
  assert.equal(refined.build, null);
});
