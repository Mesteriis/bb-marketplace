import { z } from "zod";
import { word } from "../templating/engine.ts";
import type { OfferedScaffold, ScaffoldSource } from "./catalog.ts";
import { scaffold, scaffoldIssues, type CommonLayer, type Scaffold, type ScaffoldFile } from "./model.ts";

/**
 * Templates kept in a repository (the owner's templates repository, or a local folder in its layout):
 *
 *   common/template.json, common/files/…       the files every project gets (license, AGENTS.md, .gitignore, …)
 *   templates/<id>/template.json                 the template's manifest
 *   templates/<id>/files/…                       the project's files as they are, values in {{ }}
 *   modules/<id>/module.json, modules/<id>/files/…  (format 2) parts a template takes, each under its own condition
 *
 * The manifest names the template in English and Russian, its parameters, which files are written only under a
 * condition (by glob), which are renamed (two LICENSE texts, two Dockerfiles), which are copied verbatim (a Vue file
 * writes {{ }} itself), and the .gitignore lines, .editorconfig sections and CI values the template adds.
 */

/** One file of a templates repository: text, or with `base64` its bytes; `executable` from the file's mode. */
export type TreeFile = {path: string; text: string; base64?: true; executable: boolean};
/** Text when the bytes are UTF-8 without NUL; otherwise the bytes in base64 (an icon). */
export function treeFileOf(path: string, bytes: Uint8Array, executable: boolean): TreeFile {
  if (!bytes.includes(0)) {
    try { return {path, text: new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes), executable}; } catch { /* binary */ }
  }
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return {path, text: btoa(binary), base64: true, executable};
}
/** The highest manifest format this plugin reads: 1, and 2 with modules, constants, computed flags and requires. */
export const templateFormat = 2;

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const glob = z.string().min(1).max(200).regex(/^[A-Za-z0-9_.@+{}*?\/-]+$/);
const condition = z.string().regex(/^!?[a-z][A-Za-z0-9]*(?:!?=[A-Za-z0-9._\/@+-]+)?$/);
const words = <T extends number>(max: T) => z.object({en: z.string().max(max), ru: z.string().max(max).optional()}).strict();
const label = z.object({en: z.string().min(1).max(80), ru: z.string().min(1).max(80).optional()}).strict();
const param = z.discriminatedUnion("kind", [
  z.object({name: z.string(), kind: z.literal("text"), default: z.string(), pattern: z.string().optional(), label}).strict(),
  z.object({name: z.string(), kind: z.literal("choice"), default: z.string(), choices: z.array(z.string()), label}).strict(),
  z.object({name: z.string(), kind: z.literal("flag"), default: z.boolean(), label}).strict(),
  z.object({name: z.string(), kind: z.literal("line"), default: z.string(), label}).strict(),
]);
const layout = {
  /** Glob → condition: a file matching the glob is written only when the condition holds (all of them, for several). */
  when: z.record(glob, condition).optional(),
  /** Path in files/ → path in the project (it may take values). */
  rename: z.record(glob, z.string().min(1).max(200)).optional(),
  /** Globs of files copied as they are. */
  verbatim: z.array(glob).max(100).optional(),
};
const templateFields = {
  id, title: words(100).extend({en: z.string().min(1).max(100)}), description: words(400),
  params: z.array(param).max(30), ...layout,
  ignore: z.array(z.string().max(200)).max(100).optional(), editorconfig: z.string().max(4000).optional(),
  ci: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
};
/** Format 1, as it always was: a template without modules. */
const manifest1 = z.object({format: z.literal(1), ...templateFields}).strict();
const paramName = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);
/** A constant is substituted like a text value, so it is one word; the reason says so in words, not as the pattern. */
const constant = z.string().refine(value => word.safeParse(value).success,
  {message: "one word is needed — up to 100 Latin letters, digits or . _ / @ + -, the first a letter, a digit or _"});
/** Format 2: format 1, the modules it takes and the values the form does not ask for. */
const manifest2 = z.object({format: z.literal(2), ...templateFields,
  modules: z.array(z.object({id, when: z.union([condition, z.array(condition).min(1).max(10)]).optional(),
    except: z.array(glob).max(100).optional()}).strict()).max(30).optional(),
  constants: z.record(paramName, constant).optional(),
  computed: z.record(paramName, z.union([z.object({any: z.array(paramName).min(1).max(10)}).strict(),
    z.object({all: z.array(paramName).min(1).max(10)}).strict()])).optional(),
  requires: z.record(paramName, condition).optional(),
  checks: z.array(z.record(z.string(), z.union([z.string().max(200), z.boolean()]))).max(16).optional(),
}).strict();
/** The schema of a template manifest's own format, so its reason is that format's (an unknown field in format 1). */
const manifest = (format: unknown): z.ZodType<z.infer<typeof manifest1> | z.infer<typeof manifest2>> => format === 2 ? manifest2 : manifest1;
/** The common layer stays format 1. */
const commonManifest = z.object({format: z.literal(1), ...layout}).strict();
/** A module: its files' conditions, renames and verbatim globs, and its .gitignore lines and .editorconfig sections; no parameters. */
const moduleManifest = z.object({format: z.literal(2), ...layout,
  ignore: z.array(z.string().max(200)).max(100).optional(), editorconfig: z.string().max(4000).optional()}).strict();

/** `*` within a segment, `**` across segments, `?` one character; anchored. */
function globRegex(pattern: string) {
  let source = "";
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "*" && pattern[index + 1] === "*") { source += pattern[index + 2] === "/" ? "(?:.*/)?" : ".*"; index += pattern[index + 2] === "/" ? 2 : 1; }
    else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + source + "$");
}

/** Why a manifest does not fit its schema, in a line. */
function described(error: z.ZodError) {
  return error.issues.map(issue => issue.code === "unrecognized_keys" ? "unknown field " + issue.keys.join(", ")
    // Only the first letter is lowered: a rule's own words (a name such as Latin) keep their case.
    : (issue.path.length ? issue.path.join(".") + ": " : "") + issue.message.charAt(0).toLowerCase() + issue.message.slice(1)).join("; ");
}

/** Reads a manifest: its JSON, its format, then its schema; the reason when one fails. */
function readManifest<T>(path: string, text: string | undefined, schema: z.ZodType<T> | ((format: unknown) => z.ZodType<T>)): {value: T} | {issue: string} {
  if (text === undefined) return {issue: path + " is missing."};
  let value: unknown;
  try { value = JSON.parse(text); } catch { return {issue: path + " is not JSON."}; }
  const format = (value as {format?: unknown} | null)?.format;
  if (typeof format === "number" && format > templateFormat) return {issue: path + " is of format " + format + ": it needs a newer Makosh Git."};
  const parsed = (typeof schema === "function" ? schema(format) : schema).safeParse(value);
  return parsed.success ? {value: parsed.data} : {issue: path + " does not match the template format: " + described(parsed.error) + "."};
}

/** The files under `<folder>/files/` as scaffold files: conditions by glob, renames, verbatim, bytes. */
function filesOf(tree: TreeFile[], folder: string, rules: z.infer<z.ZodObject<typeof layout>>): ScaffoldFile[] {
  const prefix = folder + "/files/";
  const when = Object.entries(rules.when ?? {}).map(([pattern, test]) => [globRegex(pattern), test] as const);
  const rename = Object.entries(rules.rename ?? {}).map(([pattern, to]) => [globRegex(pattern), to] as const);
  const verbatim = (rules.verbatim ?? []).map(globRegex);
  return tree.filter(file => file.path.startsWith(prefix)).map(file => {
    const relative = file.path.slice(prefix.length);
    const conditions = when.filter(([pattern]) => pattern.test(relative)).map(([, test]) => test);
    return {
      path: rename.find(([pattern]) => pattern.test(relative))?.[1] ?? relative, body: file.text,
      ...(conditions.length ? {when: conditions.length === 1 ? conditions[0]! : conditions} : {}),
      ...(file.executable ? {executable: true} : {}),
      ...(verbatim.some(pattern => pattern.test(relative)) ? {verbatim: true} : {}),
      ...(file.base64 ? {base64: true} : {}),
    };
  });
}

/**
 * The templates of a repository's files: its common layer, the templates offered (keys `<source>:<id>`) and those
 * refused with their reasons. A refused template does not keep the others from being offered; a broken common layer
 * refuses every template, as each would render with it.
 */
export function loadRepository(tree: TreeFile[], source: ScaffoldSource):
  {common: CommonLayer | null; offered: OfferedScaffold[]; rejected: {source: ScaffoldSource; name: string; issues: string[]}[]} {
  const text = new Map(tree.filter(file => !file.base64).map(file => [file.path, file.text]));
  const hasCommon = tree.some(file => file.path.startsWith("common/"));
  let common: CommonLayer | null = null;
  let commonIssue: string | null = null;
  if (hasCommon) {
    const read = readManifest("common/template.json", text.get("common/template.json"), commonManifest);
    if ("issue" in read) commonIssue = read.issue;
    else common = {files: filesOf(tree, "common", read.value)};
  }
  const ids = [...new Set(tree.map(file => /^templates\/([^/]+)\//.exec(file.path)?.[1]).filter((name): name is string => !!name))].sort();
  const offered: OfferedScaffold[] = [];
  const rejected: {source: ScaffoldSource; name: string; issues: string[]}[] = [];
  for (const name of ids) {
    const folder = "templates/" + name;
    if (commonIssue) { rejected.push({source, name, issues: [commonIssue]}); continue; }
    const read = readManifest(folder + "/template.json", text.get(folder + "/template.json"), manifest);
    if ("issue" in read) { rejected.push({source, name, issues: [read.issue]}); continue; }
    const m = read.value;
    if (m.id !== name) { rejected.push({source, name, issues: [folder + "/template.json: the id " + m.id + " is not its folder's name."]}); continue; }
    const labels = Object.fromEntries(m.params.flatMap(item => item.label.ru ? [[item.name, item.label.ru]] : []));
    const ru = {...(m.title.ru ? {title: m.title.ru} : {}), ...(m.description.ru ? {description: m.description.ru} : {}), ...(Object.keys(labels).length ? {labels} : {})};
    const own = filesOf(tree, folder, m);
    const modules = m.format === 2 ? modulesOf(tree, text, folder, m.modules ?? [], own) : {files: [], extras: []};
    if ("issue" in modules) { rejected.push({source, name, issues: [modules.issue]}); continue; }
    if (modules.files.length && own.length + modules.files.length > 300) {
      rejected.push({source, name, issues: [folder + ": " + (own.length + modules.files.length) + " files with its modules; a template has at most 300."]}); continue;
    }
    const raw: Scaffold = {
      id: m.id, title: m.title.en, description: m.description.en,
      params: m.params.map(({label: text, ...rest}) => ({...rest, label: text.en}) as Scaffold["params"][number]),
      files: [...own, ...modules.files],
      ...(m.ignore ? {ignore: m.ignore} : {}), ...(m.editorconfig ? {editorconfig: m.editorconfig} : {}), ...(m.ci ? {ci: m.ci} : {}),
      ...(Object.keys(ru).length ? {i18n: {ru}} : {}),
      ...(m.format === 2 ? {format: 2 as const, ...(m.constants ? {constants: m.constants} : {}), ...(m.computed ? {computed: m.computed} : {}),
        ...(m.requires ? {requires: m.requires} : {}), ...(m.checks ? {checks: m.checks} : {}),
        ...(modules.extras.length ? {extras: modules.extras} : {})} : {}),
    };
    const issues = scaffoldIssues(raw, common ?? undefined);
    if (issues.length) { rejected.push({source, name, issues}); continue; }
    offered.push({key: source + ":" + m.id, source, scaffold: scaffold.parse(raw), ...(common ? {common} : {})});
  }
  return {common, offered, rejected};
}


type ModuleUse = {id: string; when?: string | string[] | undefined; except?: string[] | undefined};
/**
 * The files a template takes from its modules, flattened into its own: each module's condition goes first in the
 * `when` of each of its files; `except` leaves out a module's files by their path in the project (the template writes
 * those itself). A module's .gitignore lines and .editorconfig sections go with its condition.
 */
function modulesOf(tree: TreeFile[], text: Map<string, string>, folder: string, uses: ModuleUse[], own: ScaffoldFile[]):
  {files: ScaffoldFile[]; extras: NonNullable<Scaffold["extras"]>} | {issue: string} {
  const files: ScaffoldFile[] = [];
  // Who writes each path, whatever the conditions: two writers of one path are a mistake, not a choice.
  const writer = new Map<string, string | null>(own.map(item => [item.path, null]));
  const extras: NonNullable<Scaffold["extras"]> = [];
  for (const use of uses) {
    const path = "modules/" + use.id + "/module.json";
    if (!text.has(path)) return {issue: folder + "/template.json: the module " + use.id + " is not in modules/ (" + path + " is missing)."};
    const read = readManifest(path, text.get(path), moduleManifest);
    if ("issue" in read) return {issue: read.issue};
    const when = use.when === undefined ? [] : [use.when].flat();
    const except = (use.except ?? []).map(globRegex);
    for (const item of filesOf(tree, "modules/" + use.id, read.value)) {
      if (except.some(pattern => pattern.test(item.path))) continue;
      const all = [...when, ...(item.when === undefined ? [] : [item.when].flat())];
      if (all.length > 10) return {issue: folder + "/template.json: the module " + use.id + "'s condition and the when of " + item.path + " are " + all.length + " conditions; at most 10."};
      if (writer.has(item.path)) {
        const other = writer.get(item.path);
        return {issue: folder + "/template.json: " + (other === null ? "two files have the path " + item.path + ", the module " + use.id + "'s and the template's; list it under the module's except."
          : "two files have the path " + item.path + ", the modules " + other + "'s and " + use.id + "'s; list it under one module's except.")};
      }
      writer.set(item.path, use.id);
      const {when: _, ...rest} = item;
      files.push(all.length ? {...rest, when: all.length === 1 ? all[0]! : all} : rest);
    }
    if (read.value.ignore?.length || read.value.editorconfig) extras.push({...(when.length ? {when: when.length === 1 ? when[0]! : when} : {}),
      ...(read.value.ignore?.length ? {ignore: read.value.ignore} : {}), ...(read.value.editorconfig ? {editorconfig: read.value.editorconfig} : {})});
  }
  return {files, extras};
}

/** A quick hash of a tree: its paths, texts and modes; the same tree loads once. */
function treeKey(tree: TreeFile[]) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  const add = (value: string) => {
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      h1 = Math.imul(h1 ^ code, 2654435761); h2 = Math.imul(h2 ^ code, 1597334677);
    }
  };
  for (const file of tree) add(file.path + "\0" + (file.executable ? "x" : "-") + (file.base64 ? "b" : "t") + file.text + "\0");
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return tree.length + ":" + (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
const loads = new Map<string, {tree: TreeFile[]; loaded: ReturnType<typeof loadRepository>}>();
/** Two trees are the same when every file has the same path, text and modes, in the same order. */
const sameTree = (a: TreeFile[], b: TreeFile[]) => a.length === b.length && a.every((file, index) => {
  const other = b[index]!;
  return file.path === other.path && file.text === other.text && !!file.executable === !!other.executable && !!file.base64 === !!other.base64;
});
/**
 * loadRepository once per tree: a templates folder is read on each view and preview, and checking every variant of
 * every template is the costly part. The last few trees are kept, each with a copy of its files to compare.
 */
export function loadRepositoryOnce(tree: TreeFile[], source: ScaffoldSource, keyOf: (tree: TreeFile[]) => string = treeKey): ReturnType<typeof loadRepository> {
  const key = source + ":" + keyOf(tree);
  // The key is a quick hash; the tree itself is compared, so two trees with one key never share templates.
  const held = loads.get(key);
  if (held && sameTree(held.tree, tree)) return held.loaded;
  const loaded = loadRepository(tree, source);
  loads.delete(key);
  loads.set(key, {tree: tree.map(file => ({...file})), loaded});
  if (loads.size > 4) loads.delete(loads.keys().next().value!);
  return loaded;
}
