import { z } from "zod";
import { CheckCommand, COMMAND_LIMITS } from "./pipeline-commands.ts";

export const PassportCommand = CheckCommand.max(COMMAND_LIMITS.total);

// Читаем и ранее сохранённые паспорта, в том числе из архивов.
export const passportCheck = z.strictObject({ command: CheckCommand, source: z.string().min(1).max(200), by: z.enum(["code", "owner"]) });
export const passportRun = z.strictObject({ command: CheckCommand, ready: z.string().max(2000).nullable(), stop: z.string().max(2000).nullable(), by: z.enum(["agent", "owner"]) });
export const projectPassport = z.strictObject({ check: passportCheck.nullable(), run: passportRun.nullable(), checkOff: z.boolean() });
export type ProjectPassport = z.infer<typeof projectPassport>;

export const livePath = z.string().max(2000).regex(/^\/(?!\/)[^\\\u0000-\u0020\u007f]*$/u);
const readyPath = z.string().max(2000).transform(value => value.replace(/^http:\/\/(?:127\.0\.0\.1|localhost):\{PORT\}(?=\/|$)/u, "") || "/").pipe(livePath);
export const passportRunInput = z.strictObject({ command: CheckCommand, ready: readyPath.nullable(), stop: CheckCommand.nullable() });
export type PassportRunInput = z.output<typeof passportRunInput>;

const MAKE = ["GNUmakefile", "makefile", "Makefile"];
const JUST = ["justfile", "Justfile", ".justfile"];
const TASK = ["Taskfile.yml", "Taskfile.yaml", "taskfile.yml", "taskfile.yaml"];
const LOCKS = { npm: ["npm-shrinkwrap.json", "package-lock.json"], pnpm: ["pnpm-lock.yaml"], yarn: ["yarn.lock"], bun: ["bun.lock", "bun.lockb"] } as const;
const PRE_COMMIT = ".pre-commit-config.yaml";

export const passportFiles = [...MAKE, ...JUST, ...TASK, ...Object.values(LOCKS).flat(), "package.json", PRE_COMMIT];
export const passportLock = new Set<string>(Object.values(LOCKS).flat());

type Target = "check" | "test";
type Choice = Omit<NonNullable<ProjectPassport["check"]>, "by">;
type Files = ReadonlyMap<string, string>;
type Manager = keyof typeof LOCKS;

function taskKeys(text: string): string[] {
  const block = /^tasks:[ \t]*(?:#.*)?\r?\n((?:[ \t].*\r?\n?|\r?\n)*)/m.exec(text)?.[1];
  if (!block) return [];
  const keys = [...block.matchAll(/^( +)(?:["']([\w-]+)["']|([\w-]+)):/gm)];
  const indent = Math.min(...keys.map(key => key[1]!.length));
  return keys.filter(key => key[1]!.length === indent).map(key => (key[2] ?? key[3])!);
}

function* buildTargets(files: Files, name: Target): Generator<Choice, undefined> {
  const make = MAKE.find(file => files.has(file));
  const just = JUST.find(file => files.has(file));
  const task = TASK.find(file => files.has(file));
  const makeRule = new RegExp(`^(?:[\\w.-]+ +)*${name}(?: +[\\w.-]+)*[ ]*:(?!=)`, "m");
  const justRule = new RegExp(`^${name}[ ]*:(?!=)`, "m");
  if (make && makeRule.test(files.get(make)!)) yield { command: `make ${name}`, source: `${make}: ${name}` };
  if (just && justRule.test(files.get(just)!)) yield { command: `just ${name}`, source: `${just}: ${name}` };
  if (task && taskKeys(files.get(task)!).includes(name)) yield { command: `task ${name}`, source: `${task}: ${name}` };
}

const Package = z.object({ scripts: z.record(z.string(), z.unknown()).optional(), packageManager: z.string().optional() });

function readPackage(files: Files): z.infer<typeof Package> | undefined {
  try { return Package.safeParse(JSON.parse(files.get("package.json") ?? "null")).data; }
  catch { return undefined; }
}

function scriptCommand(files: Files, declared: string | undefined, script: string): string {
  const name = declared?.split("@")[0];
  const known = (Object.keys(LOCKS) as Manager[]);
  const locked = (manager: Manager) => LOCKS[manager].some(file => files.has(file));
  const manager = known.find(one => one === name) ?? known.find(locked) ?? "npm";
  const run = `${manager} run ${script}`;
  if (!locked(manager)) return run;
  const yarnModern = /^yarn@(?:[2-9]|[1-9]\d+)\./.test(declared ?? "") || /^__metadata:/m.test(files.get("yarn.lock") ?? "");
  const install = manager === "npm" ? "npm ci" : `${manager} install ${manager === "yarn" && yarnModern ? "--immutable" : "--frozen-lockfile"}`;
  return `${install} && ${run}`;
}

export function chooseCheck(files: Files): Choice | null {
  const pkg = readPackage(files);
  const script = (...names: string[]): Choice | null => {
    const name = names.find(one => typeof pkg?.scripts?.[one] === "string" && (pkg.scripts[one] as string).trim() !== "");
    return name ? { command: scriptCommand(files, pkg?.packageManager, name), source: `package.json: ${name}` } : null;
  };
  const found = buildTargets(files, "check").next().value;
  const tests = () => buildTargets(files, "test").next().value;
  const choice = found ?? script("check", "verify", "ci") ??
    (files.has(PRE_COMMIT) ? { command: "pre-commit run --all-files", source: PRE_COMMIT } : null) ??
    tests() ?? script("test");
  return choice && PassportCommand.safeParse(choice.command).success ? choice : null;
}

/** Та же цель с программой и замком исходной вершины. */
export function checkOnBaseline(files: Files, { command, source }: Choice): Choice | undefined {
  if (source === PRE_COMMIT) return files.has(PRE_COMMIT) ? { command, source } : undefined;
  if (source.startsWith("package.json: ")) {
    const name = source.slice("package.json: ".length);
    const pkg = readPackage(files);
    const script = pkg?.scripts?.[name];
    if (["check", "verify", "ci", "test"].includes(name) && typeof script === "string" && script.trim() !== "") {
      return { command: scriptCommand(files, pkg?.packageManager, name), source };
    }
    return undefined;
  }
  for (const name of ["check", "test"] as const) {
    for (const target of buildTargets(files, name)) {
      if (target.command === command) return target;
    }
  }
}
