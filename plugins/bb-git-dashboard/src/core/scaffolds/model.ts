import { z } from "zod";
import { CodedError } from "../workspace.ts";
import { invalid, renderText, resolveParams, secretIssues, substitute, templateParam, word, type TemplateParam, type TemplateValues } from "../templating/engine.ts";
import { commonParams, composeName, derivedParams } from "./common-params.ts";

const condition = z.string().regex(/^!?[a-z][A-Za-z0-9]*(?:!?=[A-Za-z0-9._\/@+-]+)?$/);
const conditions = z.union([condition, z.array(condition).min(1).max(10)]);
const paramName = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);
export const scaffoldFile = z.object({
  // A binary body is base64: 256 KB of bytes take about 342 KB.
  path: z.string().max(200), body: z.string().max(352 * 1024),
  /** `flag`, `!flag`, `choice=value` or `choice!=value` (all of a list): the file is written only then. */
  when: conditions.optional(),
  executable: z.boolean().optional(),
  /** Written as it is: no values or sections in the body (a Vue or Jinja file writes {{ }} itself); the path still takes values. */
  verbatim: z.boolean().optional(),
  /** The body is the file's bytes in base64 (an icon): written as they are, never executable, never in scripts/. */
  base64: z.boolean().optional(),
});
/** A project skeleton: its parameters, its files (path and body are templates) and its additions to the common files. */
export const scaffold = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), title: z.string().min(1).max(100), description: z.string().max(400),
  params: z.array(templateParam).max(30), files: z.array(scaffoldFile).max(300),
  /** Lines added to the common `.gitignore`. */
  ignore: z.array(z.string().max(200)).max(100).optional(),
  /** Sections added to the common `.editorconfig`. */
  editorconfig: z.string().max(4000).optional(),
  /** Values for the CI template of the created project, over those its files suggest. */
  ci: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  /** The title, description and parameter labels in Russian, where the template gives them (English is the default). */
  i18n: z.object({ru: z.object({title: z.string().max(100).optional(), description: z.string().max(400).optional(),
    labels: z.record(z.string(), z.string().max(80)).optional()}).strict()}).strict().optional(),
  // Format 2: a template made of modules, with values the form does not ask for. A format 1 template has none of these.
  /** 2 for a template of format 2: its variants also cover each distinct `when`, and its checks. */
  format: z.literal(2).optional(),
  /** Values the template gives its modules, not asked in the form: written as `{{name}}` like a parameter's. */
  constants: z.record(paramName, word).optional(),
  /** Flags made of others: `any` is on when one of them is, `all` when every one is. Usable in `when` and in sections. */
  computed: z.record(paramName, z.union([z.object({any: z.array(paramName).min(1).max(10)}).strict(),
    z.object({all: z.array(paramName).min(1).max(10)}).strict()])).optional(),
  /** Flag → condition on a parameter above it: while the condition does not hold, the flag is off and the form hides it. */
  requires: z.record(paramName, condition).optional(),
  /** Values rendered when the template is checked, over the defaults, beside the variants made for each `when`. */
  checks: z.array(z.record(z.string(), z.union([z.string().max(200), z.boolean()]))).max(16).optional(),
  /** A module's .gitignore lines and .editorconfig sections, added only when its condition holds. */
  extras: z.array(z.object({when: conditions.optional(), ignore: z.array(z.string().max(200)).max(100).optional(),
    editorconfig: z.string().max(4000).optional()}).strict()).max(30).optional(),
});
export type Scaffold = z.infer<typeof scaffold>;
export type ScaffoldFile = z.infer<typeof scaffoldFile>;
/** The common files of a templates repository (its common/ folder): written into every project, under a template's own. */
export type CommonLayer = {files: ScaffoldFile[]};
/** A file to write: its text, or with `base64` its bytes in base64. */
export type ScaffoldOutput = {path: string; text: string; executable: boolean; base64?: true};

/** A file whose text is prose, where free text goes as it is; every other file is code or configuration. */
const prose = (path: string) => /\.md$/i.test(path) || /(^|\/)(LICENSE|NOTICE)$/.test(path);
/**
 * A file a shell, Make or Docker reads, where `$`, backticks and quotes expand even inside a JSON string: free text goes
 * nowhere into it (words, such as names and versions, are safe there).
 */
const shellLike = (path: string) => /(^|\/)(Makefile|GNUmakefile|Dockerfile|Containerfile)$|\.(sh|bash|zsh|mk|Dockerfile|ps1|bat|cmd)$|(^|\/)\.env\.example$/i.test(path);
const folderName = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
/** Found secret-like text: named apart from a template that does not render. */
class SecretFound extends CodedError {}

function holds(when: string | string[] | undefined, values: TemplateValues, params: Map<string, TemplateParam>): boolean {
  if (!when) return true;
  if (Array.isArray(when)) return when.every(each => holds(each, values, params));
  const [, not, key, op, expected] = /^(!?)([a-z][A-Za-z0-9]*)(?:(!?=)(.+))?$/.exec(when)!;
  const param = params.get(key!);
  if (!param || (op ? param.kind !== "choice" || !param.choices.includes(expected!) : param.kind !== "flag"))
    throw invalid("condition " + when + " needs a flag, or a choice and one of its values");
  return op ? (values[key!] === expected) === (op === "=") : (values[key!] === true) !== (not === "!");
}

function safePath(path: string) {
  const parts = path.split("/");
  const file = parts.at(-1)!;
  // .git in any case and at any depth: on a case-insensitive disk .GIT is the repository's own folder.
  if (!path || parts.some(part => !/^[A-Za-z0-9_.@+-]+$/.test(part) || part === "." || part === ".." || part.toLowerCase() === ".git")
    || (/^\.env(\.|$)/.test(file) && file !== ".env.example")) throw invalid("unsafe file path " + JSON.stringify(path));
  return path;
}

/** The values the form does not ask for, as parameters: constants as text, computed flags as flags. */
function synthetic(source: Scaffold): TemplateParam[] {
  return [...Object.entries(source.constants ?? {}).map(([name, value]) => ({name, label: name, kind: "text" as const, default: value})),
    ...Object.keys(source.computed ?? {}).map(name => ({name, label: name, kind: "flag" as const, default: false}))];
}

/**
 * The values with every flag whose `requires` does not hold turned off, in the order of the parameters, so a flag
 * required by another is settled first. The form shows these; the server renders with them.
 */
export function effectiveValues(source: Scaffold, values: TemplateValues): TemplateValues {
  return mask(source, values).values;
}

/** The flags the form hides: those whose `requires` does not hold for the values. */
export function hiddenFlags(source: Scaffold, values: TemplateValues): string[] {
  return mask(source, values).hidden;
}

function mask(source: Scaffold, values: TemplateValues): {values: TemplateValues; hidden: string[]} {
  const out = {...values};
  const hidden: string[] = [];
  if (!source.requires) return {values: out, hidden};
  const params = new Map([...commonParams, ...source.params].map(param => [param.name, param]));
  for (const param of source.params) {
    const needs = source.requires[param.name];
    if (needs === undefined || param.kind !== "flag") continue;
    if (!holds(needs, out, params)) { out[param.name] = false; hidden.push(param.name); }
  }
  return {values: out, hidden};
}

/** The computed flags for the values: each from flags or computed flags before it. */
function computedValues(source: Scaffold, values: TemplateValues): TemplateValues {
  const out: TemplateValues = {};
  for (const [name, rule] of Object.entries(source.computed ?? {})) {
    const on = (ref: string) => (Object.hasOwn(out, ref) ? out[ref] : values[ref]) === true;
    out[name] = "any" in rule ? rule.any.some(on) : rule.all.every(on);
  }
  return out;
}

/** The most files a project is written with in one go, its CI file among them. */
export const writeLimit = 400;

/** The files to write: the scaffold's, with the CI file in place of one of the same path; refused past the write limit. */
export function outputFiles<T extends {path: string}>(files: T[], ci: {path: string; text: string} | null): (T | {path: string; text: string; executable: boolean})[] {
  const all = ci ? [...files.filter(file => file.path !== ci.path), {path: ci.path, text: ci.text, executable: false}]
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : files;
  if (all.length > writeLimit) throw invalid("the project has " + all.length + " files" + (ci ? " with its CI file" : "") + "; at most " + writeLimit + " are written");
  return all;
}

/**
 * The files of a scaffold for the given values: the common files first, then the scaffold's own, a file of the same path
 * replacing the common one. Free text is checked to fit its file, paths to stay inside the project and away from
 * `.git` and `.env`, and every file to carry nothing secret-like. A flag whose `requires` does not hold is off; constants
 * and computed flags are values like the parameters'.
 */
export function buildScaffold(source: Scaffold, given: TemplateValues, suggested: Record<string, string | boolean>, common?: CommonLayer):
  {values: TemplateValues; files: ScaffoldOutput[]} {
  const list = [...commonParams, ...source.params];
  const folderRule = () => invalid("the project name must be a folder name: letters, digits, '.', '_' and '-'");
  if (Object.hasOwn(given, "name") && !folderName.test(String(given.name))) throw folderRule();
  const values = effectiveValues(source, resolveParams(list, given, suggested));
  if (!folderName.test(String(values.name))) throw folderRule();
  const author = String(values.author).trim();
  const params = new Map([...list, ...derivedParams, ...synthetic(source)].map(param => [param.name, param]));
  const all = {...values, holder: author || values.name + " contributors", composeName: composeName(String(values.name)),
    ...source.constants, ...computedValues(source, values)};
  const render = (files: {path: string; body: string; when?: string | string[]; executable?: boolean; verbatim?: boolean; base64?: boolean}[]) => {
    const out = new Map<string, ScaffoldOutput>();
    for (const file of files) {
      if (!holds(file.when, all, params)) continue;
      const path = safePath(substitute(file.path, params, all, false));
      if ([...out.keys()].some(other => other.toLowerCase() === path.toLowerCase())) throw invalid("two files have the path " + path);
      if (file.base64) {
        if (file.executable) throw invalid(path + ": a binary file may not be executable");
        if (/^scripts\//.test(path)) throw invalid(path + ": a binary file may not be in scripts/");
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.body)) throw invalid(path + ": the binary content is not base64");
        out.set(path, {path, text: file.body, executable: false, base64: true});
        continue;
      }
      const lines = shellLike(path) ? [...params.values()].filter(param => param.kind !== "line") : [...params.values()];
      let text: string;
      try { text = file.verbatim ? file.body : renderText(file.body, lines, all, {raw: prose(path)}); }
      catch (error) { throw error instanceof CodedError && error.message === "TEMPLATE_INVALID" && !(error instanceof SecretFound) ? invalid(path + ": " + error.detail) : error; }
      const found = secretIssues(text, {addresses: false});
      if (found.length) throw new SecretFound("TEMPLATE_INVALID", path + " has " + found.join(", "));
      out.set(path, {path, text, executable: file.executable === true});
    }
    return out;
  };
  const shared = render(common ? commonFiles(common, source, all, params) : []);
  const own = render(source.files);
  // A file of the template replaces the common file of its exact path; one that differs only in case would be a second
  // file on a disk that ignores case, so it is refused here rather than when the project is written.
  for (const path of own.keys()) {
    const other = [...shared.keys()].find(item => item !== path && item.toLowerCase() === path.toLowerCase());
    if (other) throw invalid("two files have the path " + path + " (" + other + " differs only in case)");
  }
  const files = new Map([...shared, ...own]);
  const size = [...files.values()].reduce((sum, file) => sum + (file.base64 ? Math.floor(file.text.length * 3 / 4) : file.text.length), 0);
  if (size > 2 * 1024 * 1024) throw invalid("the project's files are over 2 MB together");
  return {values, files: [...files.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)};
}

/**
 * A repository's common files, with the template's own .gitignore lines and .editorconfig sections appended, and a
 * module's when its condition holds.
 */
function commonFiles(common: CommonLayer, source: Scaffold, values: TemplateValues, params: Map<string, TemplateParam>): ScaffoldFile[] {
  const extras = (source.extras ?? []).filter(extra => holds(extra.when, values, params));
  const ignore = [...source.ignore ?? [], ...extras.flatMap(extra => extra.ignore ?? [])];
  const sections = [source.editorconfig ?? "", ...extras.map(extra => extra.editorconfig ?? "")].filter(Boolean);
  const extra = sections.map(section => section.replace(/\n*$/, "\n")).join("\n");
  return common.files.map(file => file.path === ".gitignore" && ignore.length ? {...file, body: file.body + "\n" + ignore.join("\n") + "\n"}
    : file.path === ".editorconfig" && extra ? {...file, body: file.body + "\n" + extra} : file);
}

/** Every value of every choice and flag, one parameter at a time from the defaults. */
function oneAtATime(params: TemplateParam[]): TemplateValues[] {
  const defaults = Object.fromEntries(params.map(param => [param.name, param.default]));
  const out: TemplateValues[] = [defaults];
  for (const param of params) {
    if (param.kind === "choice") for (const choice of param.choices) out.push({...defaults, [param.name]: choice});
    if (param.kind === "flag") out.push({...defaults, [param.name]: !param.default});
  }
  return out;
}

/**
 * The values a template is checked with: every choice and flag, one at a time from the defaults. For a template of
 * format 2 also, for each distinct `when` of its files, values that make it hold (so a file under two conditions is
 * rendered too), then its own checks over the defaults; a repeated set is left out.
 */
export function variants(input: TemplateParam[] | Scaffold): TemplateValues[] {
  if (Array.isArray(input)) return oneAtATime(input);
  const list = [...commonParams, ...input.params];
  const base = oneAtATime(list);
  if (input.format !== 2) return base;
  const defaults = base[0]!;
  const params = new Map(list.map(param => [param.name, param]));
  const out: TemplateValues[] = [];
  const seen = new Set<string>();
  const add = (values: TemplateValues) => { const key = JSON.stringify(values); if (!seen.has(key)) { seen.add(key); out.push(values); } };
  base.forEach(add);
  const whens = new Map<string, string[]>();
  for (const file of input.files) if (file.when) { const list = [file.when].flat(); whens.set(JSON.stringify(list), list); }
  for (const extra of input.extras ?? []) if (extra.when) { const list = [extra.when].flat(); whens.set(JSON.stringify(list), list); }
  for (const list of whens.values()) add(satisfying(input, list, defaults, params));
  for (const check of input.checks ?? []) add({...defaults, ...check});
  return out;
}

/** Values over `start` that make each condition hold: a computed flag through its flags, a required flag with what it needs. */
function satisfying(source: Scaffold, list: string[], start: TemplateValues, params: Map<string, TemplateParam>): TemplateValues {
  const values = {...start};
  const set = (test: string, depth = 0): void => {
    if (depth > 10) return;
    const [, not, key, op, expected] = /^(!?)([a-z][A-Za-z0-9]*)(?:(!?=)(.+))?$/.exec(test) ?? [];
    if (!key) return;
    const rule = source.computed?.[key];
    if (rule) {
      const refs = "any" in rule ? rule.any : rule.all;
      // any on: one of them; all on: each; any off: none; all off: the first one off.
      const on = not !== "!";
      if (on) ("any" in rule ? refs.slice(0, 1) : refs).forEach(ref => set(ref, depth + 1));
      else ("any" in rule ? refs : refs.slice(0, 1)).forEach(ref => set("!" + ref, depth + 1));
      return;
    }
    const param = params.get(key);
    if (!param) return;
    if (op === "=") values[key] = expected!;
    else if (op === "!=") { if (param.kind === "choice") values[key] = param.choices.find(choice => choice !== expected) ?? param.default; }
    else values[key] = not !== "!";
    const needs = source.requires?.[key];
    if (needs && values[key] === true) set(needs, depth + 1);
  };
  for (const test of list) set(test);
  return values;
}

/** Why a scaffold cannot be offered: its format, the common names, a render with every choice and flag, secret-like text. */
export function scaffoldIssues(raw: unknown, common?: CommonLayer): string[] {
  const parsed = scaffold.safeParse(raw);
  if (!parsed.success) return ["The scaffold does not match the scaffold format."];
  const source = parsed.data;
  const reserved = [...commonParams, ...derivedParams].map(param => param.name);
  const names = [...source.params.map(param => param.name), ...Object.keys(source.constants ?? {}), ...Object.keys(source.computed ?? {})];
  const taken = names.filter(name => reserved.includes(name));
  if (taken.length) return taken.map(name => "The scaffold redefines the common parameter " + name + ".");
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  if (twice.length) return twice.map(name => "The scaffold names " + name + " twice (a parameter, a constant or a computed flag).");
  const issues = [...computedIssues(source), ...requiresIssues(source)];
  if (issues.length) return issues;
  try {
    for (const values of variants(source)) outputFiles(buildScaffold(source, values, {}, common).files, null);
    return [];
  } catch (error) {
    if (error instanceof SecretFound) return [error.detail + "."];
    return ["The scaffold does not render: " + (error instanceof CodedError ? error.detail : "unknown error") + "."];
  }
}

/** A computed flag is made of flags, or computed flags before it. */
function computedIssues(source: Scaffold): string[] {
  const flags = new Set([...commonParams, ...source.params].filter(param => param.kind === "flag").map(param => param.name));
  const issues: string[] = [];
  for (const [name, rule] of Object.entries(source.computed ?? {})) {
    for (const ref of "any" in rule ? rule.any : rule.all) if (!flags.has(ref)) issues.push("The scaffold's computed " + name + ": " + ref + " is not a flag before it.");
    flags.add(name);
  }
  return issues;
}

/** Only a flag requires, and only a parameter above it: the mask settles in one pass, with no cycle. */
function requiresIssues(source: Scaffold): string[] {
  const list = [...commonParams, ...source.params];
  const issues: string[] = [];
  for (const [name, needs] of Object.entries(source.requires ?? {})) {
    const at = list.findIndex(param => param.name === name);
    if (!source.params.some(param => param.name === name && param.kind === "flag")) { issues.push("The scaffold's requires: " + name + " is not a flag of the template."); continue; }
    const ref = /^!?([a-z][A-Za-z0-9]*)/.exec(needs)![1]!;
    const refAt = list.findIndex(param => param.name === ref);
    if (refAt < 0) issues.push("The scaffold's requires: " + name + " needs " + ref + ", which is no parameter.");
    else if (refAt >= at) issues.push("The scaffold's requires: " + name + " needs a flag above it (" + ref + " is below).");
  }
  return issues;
}
