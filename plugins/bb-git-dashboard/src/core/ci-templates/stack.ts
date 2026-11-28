import { CI_NODE, ciNode } from "./node-version.ts";

/** The stacks a CI template is written for. */
export const stackIds = ["node", "python", "go", "rust", "gradle", "swift", "docker"] as const;
export type StackId = typeof stackIds[number];
export type StackValues = Record<string, string | boolean>;
/**
 * A stack found at a project's root, or in an application folder `src/<role>/` when the root has none: the files that
 * show it, the folder (`dir`, absent at the root) and the template parameters they suggest.
 */
export type Stack = {id: StackId; dir?: string; evidence: string[]; defaults: StackValues};
/** The project's tracked paths and the text of the root manifests among them (see `manifestPaths`). */
export type StackInput = {paths: string[]; manifests: Record<string, string>};

const manifests = new Set(["package.json", ".nvmrc", ".node-version", "pyproject.toml", "requirements.txt", ".python-version", "go.mod", "Cargo.toml", "Makefile",
  "settings.gradle.kts", "settings.gradle", "build.gradle.kts", "build.gradle", "Package.swift"]);
/** An application folder: `src/<role>`, one level under src/. */
export const appFile = /^(src\/[A-Za-z0-9_][A-Za-z0-9._-]*)\/([^/]+)$/;
/** The manifests worth reading — at the root and in the application folders src/<role>/ — in the order the project lists them. */
export const manifestPaths = (paths: string[]) => paths.filter(path => manifests.has(path) || manifests.has(appFile.exec(path)?.[2] ?? ""));

const major = (value: string | undefined) => /(\d+)/.exec(value ?? "")?.[1];
const minor = (value: string | undefined) => /(\d+\.\d+)/.exec(value ?? "")?.[1];

function packageJson(text: string | undefined): {packageManager?: unknown; engines?: {node?: unknown}; scripts?: Record<string, unknown>} {
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function node(root: Set<string>, files: Record<string, string>): Stack {
  const manifest = packageJson(files["package.json"]);
  const locks: [string, string][] = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"], ["package-lock.json", "npm"]];
  const lock = locks.find(([file]) => root.has(file));
  const declared = typeof manifest.packageManager === "string" ? /^(npm|pnpm|yarn|bun)@/.exec(manifest.packageManager)?.[1] : undefined;
  const scripts = manifest.scripts && typeof manifest.scripts === "object" ? manifest.scripts : {};
  const engine = typeof manifest.engines?.node === "string" ? manifest.engines.node : undefined;
  return {id: "node", evidence: ["package.json", ...(lock ? [lock[0]] : [])], defaults: {
    packageManager: declared ?? lock?.[1] ?? "npm",
    // A version file pins one version; engines is a range, and CI runs the current LTS line when it admits it.
    nodeVersion: major(files[".nvmrc"]) ?? major(files[".node-version"]) ?? (engine === undefined ? CI_NODE : ciNode(engine)),
    test: typeof scripts.test === "string", build: typeof scripts.build === "string", lint: typeof scripts.lint === "string",
    lockfile: Boolean(lock),
  }};
}

function python(root: Set<string>, files: Record<string, string>): Stack {
  const project = files["pyproject.toml"] ?? "";
  // uv by its lockfile, or by its [tool.uv] table before the first lock (a project just made from a scaffold).
  const tool = root.has("uv.lock") ? "uv" : root.has("poetry.lock") || /^\[tool\.poetry\]/m.test(project) ? "poetry"
    : /^\[tool\.uv\]/m.test(project) ? "uv"
    : root.has("requirements.txt") ? "pip" : "pyproject";
  const requires = /^requires-python\s*=\s*"([^"]*)"/m.exec(project)?.[1];
  const evidence = ["pyproject.toml", "requirements.txt", "uv.lock", "poetry.lock"].filter(file => root.has(file));
  return {id: "python", evidence, defaults: {
    pythonTool: tool,
    pythonVersion: minor(files[".python-version"]) ?? minor(requires) ?? "3.12",
    test: /\bpytest\b/.test(project) || /\bpytest\b/.test(files["requirements.txt"] ?? ""),
    lockfile: root.has("uv.lock") || root.has("poetry.lock"),
  }};
}

/**
 * The stacks of a project, found by the files at its root; when the root has none, by those of each application folder
 * src/<role>/ (the layout of the owner's templates), with the folder. A deeper subproject's manifest is not a stack.
 */
export function detectStacks({paths, manifests: files}: StackInput): Stack[] {
  const atRoot = stacksIn(new Set(paths.filter(path => !path.includes("/"))), files);
  if (atRoot.length) return atRoot;
  const dirs = [...new Set(paths.map(path => appFile.exec(path)?.[1]).filter((dir): dir is string => dir !== undefined))].sort();
  return dirs.flatMap(dir => {
    const prefix = dir + "/";
    const local = new Set(paths.filter(path => path.startsWith(prefix) && !path.slice(prefix.length).includes("/")).map(path => path.slice(prefix.length)));
    const own = Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(prefix)).map(([path, text]) => [path.slice(prefix.length), text]));
    return stacksIn(local, own).map(stack => ({...stack, dir, evidence: stack.evidence.map(path => prefix + path)}));
  });
}

function stacksIn(root: Set<string>, files: Record<string, string>): Stack[] {
  const found: Stack[] = [];
  // A Gradle or Swift project first: a package.json beside it is usually its tooling (hooks, formatters), not the app.
  const settings = ["settings.gradle.kts", "settings.gradle"].find(file => root.has(file));
  if (settings) found.push(gradle(root, files, settings));
  if (root.has("Package.swift")) found.push({id: "swift", evidence: ["Package.swift"], defaults: {}});
  if (root.has("package.json")) found.push(node(root, files));
  if (root.has("pyproject.toml") || root.has("requirements.txt")) found.push(python(root, files));
  if (root.has("go.mod")) found.push({id: "go", evidence: ["go.mod"], defaults: {goVersion: minor(/^go\s+(\S+)/m.exec(files["go.mod"] ?? "")?.[1]) ?? "1.23"}});
  if (root.has("Cargo.toml")) found.push({id: "rust", evidence: ["Cargo.toml"], defaults: {}});
  if (root.has("Dockerfile")) found.push({id: "docker", evidence: ["Dockerfile"], defaults: {}});
  return found;
}

/**
 * A Gradle build by its settings file. It is an Android one when its settings or root build file names the Android
 * Gradle Plugin (com.android, also as the settings' google() filter writes it, or the catalog's plugins.android or
 * plugins.androidApplication alias):
 * CI then sets up the Android SDK. JDK 17 is what the Android Gradle Plugin 8 and 9 need.
 */
function gradle(root: Set<string>, files: Record<string, string>, settings: string): Stack {
  const text = [settings, "build.gradle.kts", "build.gradle"].map(file => files[file] ?? "").join("\n");
  const android = /com\\*\.android|plugins\.android(?:\b|[A-Z])|^\s*android\s*\{/m.test(text);
  return {id: "gradle", evidence: [settings, ...(root.has("gradlew") ? ["gradlew"] : [])], defaults: {javaVersion: "17", android}};
}

/** Whether the project's root Makefile has a `check` target, which CI then runs instead of its own steps (ADR-011). */
export const makeCheck = ({paths, manifests: files}: StackInput) => paths.includes("Makefile") && /^check\s*:(?!=)/m.test(files.Makefile ?? "");
