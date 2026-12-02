import path from "node:path";

/** How a project is built and tested inside the sandbox. Detected automatically; any field can be overridden per project. */
export interface RunConfig {
  languages: string[];
  primary_language: string | null;
  stack: string;
  image: string;
  /** Repository-relative directory the commands run in ("" = repository root). */
  working_dir: string;
  env: Record<string, string>;
  /** Runs before every step, e.g. to create helper scripts. */
  setup: string | null;
  install: string | null;
  build: string | null;
  lint: string | null;
  test: string | null;
  notes: string[];
  overridden: string[];
}

export type RunConfigOverrides = Partial<Pick<RunConfig, "image" | "working_dir" | "install" | "build" | "lint" | "test">>;

/** Reads a repository-relative file; resolves to null when it does not exist. */
export type FileReader = (relativePath: string) => Promise<string | null>;

const HOME = "/tmp/home";

const extensionLanguages: Record<string, string> = {
  ".ts": "typescript", ".tsx": "typescript", ".mts": "typescript", ".cts": "typescript",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".vue": "javascript", ".svelte": "javascript",
  ".html": "html", ".htm": "html", ".css": "css", ".scss": "css", ".sass": "css", ".less": "css",
  ".py": "python", ".java": "java", ".kt": "kotlin", ".kts": "kotlin", ".scala": "scala", ".groovy": "groovy",
  ".cs": "csharp", ".fs": "fsharp", ".vb": "vbnet", ".cshtml": "csharp", ".razor": "csharp",
  ".php": "php", ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".cxx": "cpp", ".hpp": "cpp", ".hh": "cpp", ".hxx": "cpp",
  ".go": "go", ".rs": "rust", ".rb": "ruby", ".swift": "swift", ".dart": "dart",
  ".sql": "sql", ".sh": "shell", ".ps1": "powershell",
};

const secondaryLanguages = new Set(["sql", "shell", "powershell", "html", "css"]);

type StackDefaults = Omit<RunConfig, "languages" | "primary_language" | "working_dir" | "notes" | "overridden">;

interface StackRule {
  matches: (names: Set<string>) => boolean;
  defaults: (names: Set<string>, dir: string, files: string[]) => StackDefaults;
}

const has = (names: Set<string>, ...candidates: string[]) => candidates.some((name) => names.has(name));
const filesUnder = (files: string[], dir: string) => (dir ? files.filter((file) => file.startsWith(`${dir}/`)) : files);

const CMAKE_VERSION = "3.31.6";

// Ordered by specificity: the first rule that matches in the shallowest directory wins.
const rules: StackRule[] = [
  {
    matches: (n) => n.has("package.json"),
    defaults: (n) => ({
      stack: n.has("angular.json") ? "angular" : "node",
      image: "node:22-bookworm",
      env: { npm_config_cache: `${HOME}/.npm`, COREPACK_HOME: `${HOME}/.corepack` },
      setup: null,
      install: n.has("pnpm-lock.yaml")
        ? `corepack enable --install-directory ${HOME}/bin && pnpm install --frozen-lockfile`
        : n.has("yarn.lock")
          ? `corepack enable --install-directory ${HOME}/bin && yarn install --frozen-lockfile`
          : n.has("bun.lockb") || n.has("bun.lock")
            ? "npx --yes bun install"
            : n.has("package-lock.json") ? "npm ci" : "npm install",
      build: "npm run build --if-present",
      lint: "npm run lint --if-present",
      test: "npm run test --if-present",
    }),
  },
  {
    matches: (n) => has(n, "pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile"),
    defaults: (n) => {
      const parts = [`python -m venv ${HOME}/venv`, "pip install -q --upgrade pip"];
      if (n.has("poetry.lock")) parts.push("pip install -q poetry", "POETRY_VIRTUALENVS_CREATE=false poetry install --no-interaction");
      else if (n.has("Pipfile")) parts.push("pip install -q pipenv", "pipenv install --dev --system");
      else {
        if (n.has("requirements.txt")) parts.push("pip install -q -r requirements.txt");
        for (const extra of ["requirements-dev.txt", "requirements-test.txt", "dev-requirements.txt", "test-requirements.txt"]) {
          if (n.has(extra)) parts.push(`pip install -q -r ${extra}`);
        }
        if (has(n, "pyproject.toml", "setup.py")) parts.push(`(pip install -q -e ".[dev,test]" || pip install -q -e .)`);
      }
      parts.push("pip install -q pytest");
      return {
        stack: "python",
        image: "python:3.12-bookworm",
        env: { PIP_CACHE_DIR: `${HOME}/.cache/pip`, PATH_PREFIX: `${HOME}/venv/bin`, PYTHONDONTWRITEBYTECODE: "1" },
        setup: null,
        install: parts.join(" && "),
        build: null,
        lint: has(n, "ruff.toml", ".ruff.toml") ? "pip install -q ruff && ruff check ." : n.has(".flake8") ? "pip install -q flake8 && flake8" : null,
        test: "python -m pytest -q",
      };
    },
  },
  {
    matches: (n) => n.has("pom.xml"),
    defaults: (n) => {
      const mvn = n.has("mvnw") ? "sh ./mvnw" : "mvn";
      return {
        stack: "java-maven",
        image: "maven:3.9-eclipse-temurin-21",
        env: { MAVEN_OPTS: `-Dmaven.repo.local=${HOME}/.m2/repository -Duser.home=${HOME}` },
        setup: null,
        install: `${mvn} -B -q dependency:go-offline || true`,
        build: `${mvn} -B -q -DskipTests package`,
        lint: null,
        test: `${mvn} -B test`,
      };
    },
  },
  {
    matches: (n) => has(n, "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"),
    defaults: (n) => {
      const gradle = n.has("gradlew") ? "sh ./gradlew" : "gradle";
      return {
        stack: "java-gradle",
        image: "gradle:8-jdk21",
        env: { GRADLE_USER_HOME: `${HOME}/.gradle`, GRADLE_OPTS: "-Dorg.gradle.daemon=false" },
        setup: null,
        install: null,
        build: `${gradle} --no-daemon assemble`,
        lint: null,
        test: `${gradle} --no-daemon test`,
      };
    },
  },
  {
    matches: (n) => [...n].some((name) => /\.(sln|slnx|csproj|fsproj|vbproj)$/i.test(name)),
    defaults: () => ({
      stack: "dotnet",
      image: "mcr.microsoft.com/dotnet/sdk:8.0",
      env: { DOTNET_CLI_HOME: HOME, NUGET_PACKAGES: `${HOME}/.nuget/packages`, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
      setup: null,
      install: "dotnet restore",
      build: "dotnet build --no-restore",
      lint: null,
      test: "dotnet test --no-build",
    }),
  },
  {
    matches: (n) => n.has("composer.json"),
    defaults: (n) => ({
      stack: "php",
      image: "composer:2",
      env: { COMPOSER_HOME: `${HOME}/.composer` },
      setup: null,
      install: "composer install --no-interaction --no-progress",
      build: null,
      lint: null,
      test: n.has("artisan") ? "php artisan test" : has(n, "phpunit.xml", "phpunit.xml.dist") ? "vendor/bin/phpunit" : "composer test",
    }),
  },
  {
    matches: (n) => n.has("CMakeLists.txt"),
    defaults: () => ({
      stack: "cmake",
      image: "gcc:14",
      env: { PATH_PREFIX: `${HOME}/cmake/bin` },
      setup: null,
      // gcc images do not include CMake; a pinned release is unpacked into $HOME.
      install: `command -v cmake >/dev/null || (mkdir -p ${HOME}/cmake && curl -fsSL https://github.com/Kitware/CMake/releases/download/v${CMAKE_VERSION}/cmake-${CMAKE_VERSION}-linux-x86_64.tar.gz | tar -xz --strip-components=1 -C ${HOME}/cmake)`,
      build: `cmake -S . -B ${HOME}/build -DCMAKE_BUILD_TYPE=Debug && cmake --build ${HOME}/build -j2`,
      lint: null,
      test: `ctest --test-dir ${HOME}/build --output-on-failure`,
    }),
  },
  {
    matches: (n) => has(n, "Makefile", "makefile", "GNUmakefile"),
    defaults: () => ({ stack: "make", image: "gcc:14", env: {}, setup: null, install: null, build: "make", lint: null, test: "make test" }),
  },
  {
    matches: (n) => n.has("go.mod"),
    defaults: () => ({
      stack: "go",
      image: "golang:1.23-bookworm",
      env: { GOPATH: `${HOME}/go`, GOCACHE: `${HOME}/.cache/go-build`, GOFLAGS: "-buildvcs=false" },
      setup: null,
      install: "go mod download",
      build: "go build ./...",
      lint: "go vet ./...",
      test: "go test ./...",
    }),
  },
  {
    matches: (n) => n.has("Cargo.toml"),
    defaults: () => ({
      stack: "rust",
      image: "rust:1-bookworm",
      env: { CARGO_HOME: `${HOME}/.cargo`, CARGO_TARGET_DIR: `${HOME}/target` },
      setup: null,
      install: "cargo fetch",
      build: "cargo build",
      lint: null,
      test: "cargo test",
    }),
  },
  {
    matches: (n) => n.has("Gemfile"),
    defaults: (n, dir, files) => ({
      stack: "ruby",
      image: "ruby:3.3-bookworm",
      env: { BUNDLE_PATH: `${HOME}/.bundle`, GEM_HOME: `${HOME}/.gem` },
      setup: null,
      install: "bundle install",
      build: null,
      lint: n.has(".rubocop.yml") ? "bundle exec rubocop" : null,
      test: filesUnder(files, dir).some((file) => file.includes("/spec/") || file.startsWith("spec/")) ? "bundle exec rspec" : "bundle exec rake test",
    }),
  },
];

function detectLanguages(files: string[]): { languages: string[]; primary: string | null } {
  const counts = new Map<string, number>();
  for (const file of files) {
    const language = extensionLanguages[path.posix.extname(file).toLowerCase()];
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  const languages = [...counts.entries()].sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b)).map(([language]) => language);
  return { languages, primary: languages.find((language) => !secondaryLanguages.has(language)) ?? languages[0] ?? null };
}

/** Detects the stack from repository file paths: root first, then up to two levels deep (monorepos). */
export function detectToolchain(files: string[]): RunConfig {
  const { languages, primary } = detectLanguages(files);
  const byDir = new Map<string, Set<string>>();
  for (const file of files) {
    const dir = path.posix.dirname(file) === "." ? "" : path.posix.dirname(file);
    if (dir && (dir.split("/").length > 2 || dir.split("/").some((part) => part === "node_modules" || part.startsWith(".")))) continue;
    const names = byDir.get(dir) ?? new Set<string>();
    names.add(path.posix.basename(file));
    byDir.set(dir, names);
  }
  const depth = (dir: string) => (dir === "" ? 0 : dir.split("/").length);
  const dirs = [...byDir.keys()].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  for (const dir of dirs) {
    const names = byDir.get(dir) ?? new Set<string>();
    const rule = rules.find((candidate) => candidate.matches(names));
    if (rule) {
      return { languages, primary_language: primary, working_dir: dir, notes: [], overridden: [], ...rule.defaults(names, dir, files) };
    }
  }
  const staticSite = files.some((file) => /\.html?$/i.test(file));
  return {
    languages,
    primary_language: primary,
    stack: staticSite ? "static-web" : "generic",
    image: staticSite ? "node:22-bookworm" : "buildpack-deps:bookworm",
    working_dir: "",
    env: staticSite ? { npm_config_cache: `${HOME}/.npm` } : {},
    setup: null,
    install: null,
    build: null,
    lint: staticSite ? `npx --yes htmlhint@1 "**/*.html"` : null,
    test: null,
    notes: [staticSite
      ? "Static HTML/CSS site: no automated tests; changes are lint-checked and must be verified in a browser."
      : "No build system detected; set install/build/test commands for this project."],
    overridden: [],
  };
}

function nearest(version: number, available: number[]): number {
  return available.find((candidate) => candidate >= version) ?? available[available.length - 1];
}

/**
 * Refines the detected toolchain with file contents after the repository is cloned: SDK versions
 * (.NET TargetFramework, Java release), Angular/Karma, and which npm scripts really exist.
 */
export async function refineToolchain(config: RunConfig, read: FileReader, files: string[]): Promise<RunConfig> {
  const next: RunConfig = { ...config, env: { ...config.env }, notes: [...config.notes] };
  const inDir = (name: string) => (config.working_dir ? `${config.working_dir}/${name}` : name);

  if (config.stack === "node" || config.stack === "angular") {
    const pkg = parseJson(await read(inDir("package.json"))) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null;
    const scripts = pkg?.scripts ?? {};
    const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
    if (!scripts.build) next.build = null;
    if (!scripts.lint) next.lint = null;
    if (!scripts.test || /no test specified/i.test(scripts.test)) next.test = null;
    if (deps["@angular/core"] || config.stack === "angular") {
      next.stack = "angular";
      const angular = parseJson(await read(inDir("angular.json"))) as { projects?: Record<string, { architect?: Record<string, { builder?: string }> }> } | null;
      const builders = Object.values(angular?.projects ?? {}).map((project) => project.architect?.test?.builder ?? "");
      const karma = builders.some((builder) => builder.includes("karma")) || Boolean(deps.karma);
      if (builders.some(Boolean) || scripts.test?.includes("ng test")) {
        next.test = `npx ng test --watch=false${karma ? " --browsers=ChromeHeadless" : ""}`;
      }
      if (karma) {
        // Image with Google Chrome; the wrapper adds flags Chrome needs in an unprivileged container.
        next.image = "cimg/node:lts-browsers";
        next.env.CHROME_BIN = `${HOME}/bin/chrome`;
        next.setup = `printf '#!/bin/sh\\nexec google-chrome --no-sandbox --disable-gpu --disable-dev-shm-usage "$@"\\n' > ${HOME}/bin/chrome && chmod +x ${HOME}/bin/chrome`;
      }
    }
    if (!next.test && !(config.overridden?.includes("test") && config.test)) {
      next.notes.push("package.json has no test script; only configured build and lint checks can run.");
    }
  }

  if (config.stack === "dotnet") {
    const projectFiles = filesUnder(files, config.working_dir).filter((file) => /\.(csproj|fsproj|vbproj)$/i.test(file)).slice(0, 20);
    const versions: number[] = [];
    let netFramework = false;
    for (const file of projectFiles) {
      const content = (await read(file)) ?? "";
      for (const match of content.matchAll(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/gi)) {
        for (const framework of match[1].split(";")) {
          const modern = /^net(\d+)\.\d/i.exec(framework.trim());
          if (modern) versions.push(Number(modern[1]));
          else if (/^net\d{2,3}$|^netframework/i.test(framework.trim())) netFramework = true;
        }
      }
      if (/<TargetFrameworkVersion>v4/i.test(content)) netFramework = true;
    }
    if (versions.length) next.image = `mcr.microsoft.com/dotnet/sdk:${nearest(Math.max(...versions), [6, 7, 8, 9, 10])}.0`;
    if (netFramework) next.notes.push(".NET Framework (4.x) projects only build on Windows; those projects cannot be verified in the Linux sandbox.");
  }

  if (config.stack === "java-maven") {
    const pom = (await read(inDir("pom.xml"))) ?? "";
    const raw = /<(?:maven\.compiler\.release|java\.version|maven\.compiler\.source|release)>\s*(?:1\.)?(\d+)/i.exec(pom)?.[1];
    if (raw) next.image = `maven:3.9-eclipse-temurin-${nearest(Number(raw), [8, 11, 17, 21])}`;
  }

  if (config.stack === "java-gradle") {
    const script = (await read(inDir("build.gradle.kts"))) ?? (await read(inDir("build.gradle"))) ?? "";
    const raw = /languageVersion(?:\.set)?\s*[(=]\s*JavaLanguageVersion\.of\((\d+)\)/.exec(script)?.[1]
      ?? /JavaVersion\.VERSION_(?:1_)?(\d+)/.exec(script)?.[1]
      ?? /sourceCompatibility\s*=\s*['"]?(?:1\.)?(\d+)/.exec(script)?.[1];
    if (raw) next.image = `gradle:8-jdk${nearest(Number(raw), [8, 11, 17, 21])}`;
  }

  if (filesUnder(files, config.working_dir).some((file) => /\.vcxproj$/i.test(file)) && config.stack === "generic") {
    next.notes.push("Visual Studio C/C++ projects (.vcxproj) need MSBuild on Windows; add a CMakeLists.txt or set build/test commands.");
  }
  return keepOverrides(next, config);
}

function parseJson(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function applyOverrides(config: RunConfig, overrides: RunConfigOverrides = {}): RunConfig {
  const next: RunConfig = { ...config, overridden: [...config.overridden] };
  for (const key of ["image", "working_dir", "install", "build", "lint", "test"] as const) {
    const value = overrides[key];
    if (value === undefined) continue;
    const trimmed = value === null ? null : value.trim();
    if (key === "image" || key === "working_dir") next[key] = trimmed ?? "";
    else next[key] = trimmed ? trimmed : null;
    if (!next.overridden.includes(key)) next.overridden.push(key);
  }
  return next;
}

/** Overrides win over detection, so re-detection after cloning keeps what the user configured. */
export function keepOverrides(detected: RunConfig, saved: RunConfig): RunConfig {
  const overrides: Record<string, string | null> = {};
  for (const key of saved.overridden ?? []) {
    if (key === "image" || key === "working_dir" || key === "install" || key === "build" || key === "lint" || key === "test") {
      overrides[key] = saved[key];
    }
  }
  return applyOverrides(detected, overrides as RunConfigOverrides);
}

/** Shell script that runs one step inside the sandbox with the stack's environment. */
export function sandboxScript(config: RunConfig, command: string, workspace = "/workspace"): string {
  const { PATH_PREFIX, ...env } = config.env;
  const exports = Object.entries({ HOME, XDG_CACHE_HOME: `${HOME}/.cache`, CI: "true", ...env })
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`);
  const pathPrefix = [`${HOME}/bin`, PATH_PREFIX].filter(Boolean).join(":");
  const cwd = config.working_dir ? path.posix.join(workspace, config.working_dir) : workspace;
  return [
    "set -e",
    ...exports,
    `export PATH=${shellQuote(pathPrefix)}:"$PATH"`,
    `mkdir -p "$HOME/bin"`,
    ...(config.setup ? [config.setup] : []),
    `cd ${shellQuote(cwd)}`,
    "set +e",
    command,
  ].join("\n");
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
