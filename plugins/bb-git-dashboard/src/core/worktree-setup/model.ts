import { z } from "zod";
import { isBidiControl } from "../bidi.ts";

/**
 * Preparing a new worktree: files copied from the copy it was made from, then commands run in it. The setting is the
 * OWNER's alone, kept per repository in the plugin's own storage (never read from a file of the repository: that would be
 * code from whoever made a commit, run as the owner). Off by default. Commands are argv arrays: no shell, ever.
 */
export const setupLimits = {
  copy: 20, commands: 10, args: 20, pathLength: 300, argLength: 500,
  fileBytes: 1024 * 1024, tailBytes: 256 * 1024, defaultTimeoutMs: 5 * 60_000, maxTimeoutMs: 15 * 60_000, totalMs: 30 * 60_000, minTimeoutMs: 100,
} as const;

const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const GLOB = /[*?[\]{}\\~]/;

/** Why a copy path is refused (a code), or null when it is a literal relative path inside the copy. */
export function copyPathProblem(path: string): string | null {
  if (path.length === 0) return "EMPTY";
  if (path.length > setupLimits.pathLength) return "PATH_TOO_LONG";
  if (CONTROL.test(path)) return "CONTROL_CHARACTER";
  if (GLOB.test(path)) return "PATTERN";
  if (path.startsWith("/")) return "ABSOLUTE";
  const parts = path.split("/");
  if (parts.some(part => part === "" || part === "." || part === "..")) return "ESCAPES";
  if (parts.some(part => part.toLowerCase() === ".git")) return "GIT_DIRECTORY";
  return null;
}

/** Why an argv is refused (a code), or null. argv[0] is a bare name or a relative path inside the worktree; the rest are plain text. */
export function argvProblem(argv: readonly string[]): string | null {
  if (argv.length === 0) return "EMPTY";
  if (argv.length > setupLimits.args) return "TOO_MANY_ARGS";
  if (argv.some(arg => arg === "" || arg.length > setupLimits.argLength || /[\0\r\n]/.test(arg))) return "BAD_ARGUMENT";
  const program = argv[0]!;
  if (/\s/.test(program) || CONTROL.test(program) || program.startsWith("~")) return "BAD_PROGRAM";
  if (!program.includes("/")) return program === "." || program === ".." ? "BAD_PROGRAM" : null;
  if (program.startsWith("/")) return "ABSOLUTE_PROGRAM";
  const parts = (program.startsWith("./") ? program.slice(2) : program).split("/");
  if (parts.some(part => part === "" || part === "." || part === "..")) return "PROGRAM_ESCAPES";
  if (parts.some(part => part.toLowerCase() === ".git")) return "GIT_DIRECTORY";
  return null;
}

const copyPath = z.string().superRefine((path, context) => {
  const problem = copyPathProblem(path);
  if (problem) context.addIssue({code: "custom", message: problem});
});
const command = z.object({
  argv: z.array(z.string()).superRefine((argv, context) => {
    const problem = argvProblem(argv);
    if (problem) context.addIssue({code: "custom", message: problem});
  }),
  timeoutMs: z.number().int().min(setupLimits.minTimeoutMs).max(setupLimits.maxTimeoutMs).optional(),
}).strict();
export const setupConfig = z.object({
  enabled: z.boolean().default(false),
  copy: z.array(copyPath).max(setupLimits.copy).default([]),
  commands: z.array(command).max(setupLimits.commands).default([]),
  onFailure: z.enum(["continue", "stop"]).default("stop"),
}).strict();
export type SetupConfig = z.infer<typeof setupConfig>;
export type SetupCommand = z.infer<typeof command>;
export const defaultSetup: SetupConfig = {enabled: false, copy: [], commands: [], onFailure: "stop"};
export const setupIsEmpty = (setup: SetupConfig) => setup.copy.length === 0 && setup.commands.length === 0;

const quoted = (arg: string) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : '"' + arg.replace(/(["\\])/g, "\\$1") + '"';
/** An argv as one line the owner can read and edit; `parseCommandLine` reads it back. */
export const formatCommand = (argv: readonly string[]) => argv.map(quoted).join(" ");
/**
 * One line into an argv: spaces separate, double quotes group, a backslash inside quotes escapes a quote or a backslash. Nothing else is
 * special: `$(…)`, back ticks, `;`, `&&`, `|`, `>` and `*` stay ordinary text, because no shell reads the result. Null for an unclosed quote.
 */
export function parseCommandLine(line: string): string[] | null {
  const argv: string[] = [];
  let current: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char === '"') {
      current ??= "";
      for (i++; ; i++) {
        if (i >= line.length) return null;
        const inner = line[i]!;
        if (inner === '"') break;
        if (inner === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) { current += line[++i]; continue; }
        current += inner;
      }
    } else if (/\s/.test(char)) { if (current !== null) { argv.push(current); current = null; } }
    else current = (current ?? "") + char;
  }
  if (current !== null) argv.push(current);
  return argv;
}
/** Text of the owner's own list as the dialog may show it: control, format and direction characters as their code point, so none hides or reorders anything. */
export const visibleText = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, char => "U+" + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"));

/** What the owner confirms: every path and every command as written, one argument at a time, made visible. */
export function confirmationLines(setup: SetupConfig): string[] {
  return [
    ...setup.copy.map(path => "copy: " + visibleText(path)),
    ...setup.commands.map(item => "run: " + visibleText(formatCommand(item.argv)) + (item.timeoutMs ? " (" + item.timeoutMs / 1000 + " s)" : "")),
    "on failure: " + setup.onFailure,
  ];
}

/** The commands as the owner's lines now stand, each keeping the timeout of the identical command before (the dialog cannot set one): by content, never by line number. */
export function carryTimeouts(previous: readonly SetupCommand[], argvs: readonly (readonly string[])[]): SetupCommand[] {
  return argvs.map(argv => {
    const same = previous.find(item => item.argv.length === argv.length && item.argv.every((arg, index) => arg === argv[index]));
    return {argv: [...argv], ...(same?.timeoutMs ? {timeoutMs: same.timeoutMs} : {})};
  });
}

/** Output of a command as a person may read it: no escapes, controls or direction characters; lines and tabs stay. */
export function sanitizeTail(text: string): string {
  const plain = text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\u001b[@-_]/g, "");
  let out = "";
  for (const char of plain) {
    const code = char.codePointAt(0)!;
    out += char === "\n" || char === "\t" ? char : code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0) || isBidiControl(code) || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(char) ? "?" : char;
  }
  return out;
}

export type CopyRow = {path: string; status: "copied" | "exists" | "missing" | "rejected" | "tracked"; code?: string; bytes?: number};
export type CommandRow = {index: number; name: string; status: "ok" | "failed" | "timeout" | "cancelled" | "skipped" | "rejected"; exitCode: number | null; durationMs: number; tail: string; truncated: boolean};
export type SetupReport = {state: "done" | "failed"; copy: CopyRow[]; commands: CommandRow[]};
export type AgentCommandRow = Omit<CommandRow, "tail" | "truncated">;
export type AgentSetupReport = {state: SetupReport["state"]; copy: CopyRow[]; commands: AgentCommandRow[]};

export const copyRow = z.object({path: z.string().max(400), status: z.enum(["copied", "exists", "missing", "rejected", "tracked"]), code: z.string().max(40).optional(), bytes: z.number().int().optional()});
export const commandRow = z.object({index: z.number().int(), name: z.string().max(520), status: z.enum(["ok", "failed", "timeout", "cancelled", "skipped", "rejected"]),
  exitCode: z.number().int().nullable(), durationMs: z.number().int(), tail: z.string().max(setupLimits.tailBytes), truncated: z.boolean()});
export const setupReport = z.object({state: z.enum(["done", "failed"]), copy: z.array(copyRow).max(setupLimits.copy), commands: z.array(commandRow).max(setupLimits.commands)});

const shown = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?").replace(/["`]/g, "");
/** For an agent: what happened, never what was printed. A command may print a secret; a copied file's content is never read into a report. */
export function agentReport(report: SetupReport): AgentSetupReport {
  return {state: report.state, copy: report.copy.map(row => ({...row, path: shown(row.path)})),
    commands: report.commands.map(({tail: _tail, truncated: _truncated, ...rest}) => ({...rest, name: shown(rest.name)}))};
}
/** For the owner in the interface: the tail cleaned and capped. */
export function ownerReport(report: SetupReport): SetupReport {
  return {...report, commands: report.commands.map(row => ({...row, tail: sanitizeTail(row.tail).slice(-setupLimits.tailBytes)}))};
}
