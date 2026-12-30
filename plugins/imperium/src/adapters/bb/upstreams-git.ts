// Git-источник доноров (P8-05, R23). Сам процессов не запускает: запускатель git приходит зависимостью с закрытым
// перечнем команд, настоящий — в P8-05b (ADR-0007 §3, п. 4 (iv)). Код донора не исполняется и не извлекается в рабочее
// дерево: только зеркало, чтение объектов и патч в изолированную копию внутри `root`.
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { COMMON_GIT_OVERRIDES } from "./repo-config-policy.ts";
import { isCommit, isRelativePath, isSourceUrl, isSubdir, type ComponentInput } from "../../core/upstreams/component.ts";
import { isImported, type ChangedFile, type ChangeKind, type Unread, type Update } from "../../core/upstreams/compare.ts";
import type { SourceSnapshot, UpstreamSource } from "../../core/upstreams/registry.ts";

export type GitCommand =
  | { readonly kind: "init_mirror" }
  | { readonly kind: "fetch_head"; readonly url: string }
  | { readonly kind: "commit_exists"; readonly commit: string }
  | { readonly kind: "log"; readonly from: string; readonly path: string }
  | { readonly kind: "show_file"; readonly rev: string; readonly path: string }
  | { readonly kind: "diff_raw"; readonly from: string; readonly to: string; readonly subdir: string }
  | { readonly kind: "diff_numstat"; readonly from: string; readonly to: string; readonly subdir: string }
  | { readonly kind: "diff_patch"; readonly from: string; readonly to: string; readonly subdir: string; readonly paths: readonly string[] }
  | { readonly kind: "apply_check" }
  | { readonly kind: "apply" };

export interface GitInvocation {
  readonly cwd: string;
  readonly command: GitCommand;
  /** Стандартный ввод: патч для `apply`. */
  readonly input?: Uint8Array;
}

/** Исполняет `git` без оболочки с аргументами и окружением из `gitArgv(invocation)`; добавляет только `PATH`. */
export type GitRunner = (invocation: GitInvocation) => Promise<{ readonly code: number; readonly stdout: Uint8Array }>;

export type UpstreamGitCode =
  | "invalid_argument" | "source_refused" | "source_unreachable" | "baseline_missing" | "commit_unknown" | "unsafe_entry"
  | "target_outside_root" | "clean_room_port";

export class UpstreamGitError extends Error {
  readonly code: UpstreamGitCode;
  constructor(code: UpstreamGitCode) {
    super(code);
    this.code = code;
  }
}

function need(condition: boolean, code: UpstreamGitCode = "invalid_argument"): void {
  if (!condition) throw new UpstreamGitError(code);
}

const HEAD = "refs/upstream/head";
const SAFE = [
  ...COMMON_GIT_OVERRIDES.flatMap((value) => ["-c", value]),
  "-c", "protocol.ext.allow=never", "-c", "transfer.fsckObjects=true",
];
const DIFF = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];
const relative = (subdir: string): string[] => (subdir === "." ? [] : [`--relative=${subdir}/`]);
const under = (subdir: string, path: string): string => (subdir === "." ? path : `${subdir}/${path}`);

function range(from: string, to: string, subdir: string): void {
  need(isCommit(from) && isCommit(to) && isSubdir(subdir));
}

type Builders = { readonly [K in GitCommand["kind"]]: (command: Extract<GitCommand, { kind: K }>) => string[] };

// Закрытый перечень: подкоманда и ключи заданы здесь, извне приходят только проверенные адрес, коммит и путь.
const BUILDERS: Builders = {
  init_mirror: () => ["init", "--bare", "--quiet"],
  fetch_head: ({ url }) => {
    need(isSourceUrl(url), "source_refused");
    return ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", url, `+HEAD:${HEAD}`];
  },
  commit_exists: ({ commit }) => {
    need(isCommit(commit));
    return ["cat-file", "-e", `${commit}^{commit}`];
  },
  log: ({ from, path }) => {
    need(isCommit(from) && isSubdir(path));
    return ["log", "--reverse", "--max-count=500", "--format=%H%x00%s%x00", `${from}..${HEAD}`, "--", path];
  },
  show_file: ({ rev, path }) => {
    need((rev === "head" || isCommit(rev)) && isRelativePath(path));
    return ["cat-file", "blob", `${rev === "head" ? HEAD : rev}:${path}`];
  },
  diff_raw: ({ from, to, subdir }) => {
    range(from, to, subdir);
    return [...DIFF, "--raw", "--no-abbrev", "-z", ...relative(subdir), from, to, "--", subdir];
  },
  diff_numstat: ({ from, to, subdir }) => {
    range(from, to, subdir);
    return [...DIFF, "--numstat", "-z", ...relative(subdir), from, to, "--", subdir];
  },
  diff_patch: ({ from, to, subdir, paths }) => {
    range(from, to, subdir);
    need(paths.length > 0 && paths.every(isRelativePath));
    return [...DIFF, "--binary", "--src-prefix=a/", "--dst-prefix=b/", ...relative(subdir), from, to, "--", ...paths.map((p) => under(subdir, p))];
  },
  apply_check: () => ["apply", "--check", "--whitespace=nowarn", "-"],
  apply: () => ["apply", "--whitespace=nowarn", "-"],
};

/** Аргументы и окружение одной команды: чужая конфигурация, запрос пароля и лишние протоколы выключены. */
export function gitArgv(invocation: GitInvocation): { args: readonly string[]; env: Readonly<Record<string, string>> } {
  const { command, cwd } = invocation;
  need(Object.hasOwn(BUILDERS, command.kind));
  const build = BUILDERS[command.kind] as (value: GitCommand) => string[];
  return {
    args: [...SAFE, ...build(command)],
    env: {
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:file",
      // Потолок не даёт git найти внешний репозиторий выше копии и молча пропустить патч.
      GIT_LITERAL_PATHSPECS: "1", GIT_ATTR_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(cwd), LC_ALL: "C",
    },
  };
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const LICENSE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING"];
const LINK_MODES: readonly string[] = ["120000", "160000"];

function parseLog(output: string): SourceSnapshot["commits"] {
  const tokens = output.split("\0");
  const commits: { commitId: string; summary: string }[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    commits.push({ commitId: (tokens[i] as string).trim(), summary: tokens[i + 1] as string });
  }
  return commits;
}

const NUL = 0;
const TAB = 9;

function split(bytes: Uint8Array, separator: number): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let start = 0;
  for (let at = bytes.indexOf(separator); at >= 0; at = bytes.indexOf(separator, start)) {
    parts.push(bytes.subarray(start, at));
    start = at + 1;
  }
  parts.push(bytes.subarray(start));
  return parts;
}

// Имя из `-z` сравнивается по байтам: latin1 переводит каждый байт в свой знак без потерь.
const keyOf = (name: Uint8Array): string => Buffer.from(name).toString("latin1");
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const escaped = (name: Uint8Array): string =>
  [...name].map((byte) => (byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, "0")}`)).join("");

/** Имя без потерь или нет: не UTF-8 и управляющие знаки в команды и в копию не идут. */
function nameOf(name: Uint8Array): { path: string; readable: boolean } {
  try {
    const path = UTF8.decode(name);
    return { path, readable: isRelativePath(path) };
  } catch {
    return { path: escaped(name), readable: false };
  }
}

interface RawEntry {
  readonly key: string;
  readonly path: string;
  readonly readable: boolean;
  readonly status: ChangedFile["status"];
}

/** `--raw -z`: пары «режимы и статус», «имя». Ссылки и подмодули в копию не переносятся. */
function parseRaw(output: Uint8Array): RawEntry[] {
  const fields = split(output, NUL);
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode = "", newMode = "", , , status = ""] = text(fields[i] as Uint8Array).slice(1).split(" ");
    need(!LINK_MODES.includes(oldMode) && !LINK_MODES.includes(newMode), "unsafe_entry");
    const name = fields[i + 1] as Uint8Array;
    entries.push({ key: keyOf(name), ...nameOf(name), status: status === "A" || status === "D" ? status : "M" });
  }
  return entries;
}

/** `--numstat -z`: «добавлено TAB удалено TAB имя»; у двоичного файла вместо чисел `-`. */
function parseNumstat(output: Uint8Array): Map<string, number | null> {
  const counts = new Map<string, number | null>();
  for (const record of split(output, NUL)) {
    const [added, , ...name] = split(record, TAB);
    if (added === undefined || name.length === 0) continue;
    const key = name.map(keyOf).join("\t");
    counts.set(key, text(added) === "-" ? null : Number(text(added)));
  }
  return counts;
}

/** Добавленные строки патча ОДНОГО файла: заголовки с именем не разбираются. */
function addedLines(patch: string): string[] {
  const added: string[] = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk && line.startsWith("+")) added.push(line.slice(1));
  }
  return added;
}

export interface TrialPortInput {
  readonly component: ComponentInput;
  readonly commitId: string;
  readonly kind: ChangeKind;
  /** Изолированная копия нашего переноса внутри `root`; вне него и в зеркалах перенос не делается. */
  readonly targetDir: string;
}

export interface TrialPortResult {
  readonly applied: { readonly ok: boolean; readonly files: readonly string[] };
  readonly update: Update;
}

export function createUpstreamsGit(deps: { readonly root: string; readonly git: GitRunner }) {
  const run = (cwd: string, command: GitCommand, input?: Uint8Array) => deps.git(input === undefined ? { cwd, command } : { cwd, command, input });

  async function expect(cwd: string, command: GitCommand, code: UpstreamGitCode): Promise<Uint8Array> {
    const result = await run(cwd, command);
    need(result.code === 0, code);
    return result.stdout;
  }

  /** Зеркало донора со свежей вершиной и проверенным базовым коммитом. */
  async function mirror(component: ComponentInput): Promise<string> {
    need(isSourceUrl(component.sourceUrl), "source_refused");
    need(isCommit(component.baselineCommit) && isSubdir(component.subdir));
    const dir = join(deps.root, "mirrors", sha256(component.id).slice(0, 16));
    mkdirSync(dir, { recursive: true });
    await expect(dir, { kind: "init_mirror" }, "source_unreachable");
    await expect(dir, { kind: "fetch_head", url: component.sourceUrl }, "source_unreachable");
    await expect(dir, { kind: "commit_exists", commit: component.baselineCommit }, "baseline_missing");
    return dir;
  }

  async function licenseHash(dir: string, rev: string, subdir: string): Promise<string | null> {
    const places = [...(subdir === "." ? [] : LICENSE_NAMES.map((name) => `${subdir}/${name}`)), ...LICENSE_NAMES];
    for (const path of places) {
      const result = await run(dir, { kind: "show_file", rev, path });
      if (result.code === 0) return sha256(result.stdout);
    }
    return null;
  }

  async function snapshot(component: ComponentInput): Promise<SourceSnapshot> {
    const dir = await mirror(component);
    const log = await expect(dir, { kind: "log", from: component.baselineCommit, path: component.subdir }, "source_unreachable");
    return { componentId: component.id, commits: parseLog(text(log)), licenseHash: await licenseHash(dir, "head", component.subdir) };
  }

  const range = (component: ComponentInput, to: string) => ({ from: component.baselineCommit, to, subdir: component.subdir });

  const unread = (entry: RawEntry, reason: Unread): ChangedFile => ({ path: entry.path, status: entry.status, added: [], unread: reason });

  /** Файл прочитан, только если разобрано ровно столько добавленных строк, сколько назвал git. */
  async function inspect(dir: string, component: ComponentInput, commitId: string, entry: RawEntry, count: number | null | undefined): Promise<ChangedFile> {
    if (!entry.readable) return unread(entry, "unsafe_name");
    if (count === null) return unread(entry, "binary");
    const file = { path: entry.path, status: entry.status };
    if (count === 0) return { ...file, added: [] };
    const command: GitCommand = { kind: "diff_patch", ...range(component, commitId), paths: [entry.path] };
    const added = addedLines(text(await expect(dir, command, "commit_unknown")));
    return added.length === count ? { ...file, added } : unread(entry, "unparsed");
  }

  async function changes(dir: string, component: ComponentInput, commitId: string): Promise<ChangedFile[]> {
    const raw = await expect(dir, { kind: "diff_raw", ...range(component, commitId) }, "commit_unknown");
    const counts = parseNumstat(await expect(dir, { kind: "diff_numstat", ...range(component, commitId) }, "commit_unknown"));
    const files: ChangedFile[] = [];
    for (const entry of parseRaw(raw)) files.push(await inspect(dir, component, commitId, entry, counts.get(entry.key)));
    return files;
  }

  async function read(component: ComponentInput, commitId: string, kind: ChangeKind): Promise<{ dir: string; update: Update }> {
    need(isCommit(commitId));
    const dir = await mirror(component);
    await expect(dir, { kind: "commit_exists", commit: commitId }, "commit_unknown");
    const files = await changes(dir, component, commitId);
    return { dir, update: { commitId, kind, files, licenseHash: await licenseHash(dir, commitId, component.subdir) } };
  }

  /** Настоящий путь копии: внутри `root`, не он сам и не зеркала. */
  function insideRoot(targetDir: string): string {
    let real = "";
    let root = "";
    try {
      root = realpathSync(deps.root);
      real = realpathSync(targetDir);
    } catch {
      throw new UpstreamGitError("target_outside_root");
    }
    need(real.startsWith(root + sep), "target_outside_root");
    outsideMirrors(root, real);
    return real;
  }

  // По `dev` и `ino`, а не по имени: на файловой системе без различия регистра `MIRRORS` — тот же каталог.
  function outsideMirrors(root: string, target: string): void {
    const mirrors = join(root, "mirrors");
    mkdirSync(mirrors, { recursive: true });
    const banned = statSync(mirrors);
    // Второе условие — конец файловой системы: без него путь вне `root` крутил бы цикл вечно.
    for (let at = target; at !== root && at !== dirname(at); at = dirname(at)) {
      const here = statSync(at);
      need(here.ino !== banned.ino || here.dev !== banned.dev, "target_outside_root");
    }
  }

  async function apply(target: string, patch: Uint8Array): Promise<boolean> {
    if ((await run(target, { kind: "apply_check" }, patch)).code !== 0) return false;
    return (await run(target, { kind: "apply" }, patch)).code === 0;
  }

  async function trialPort(input: TrialPortInput): Promise<TrialPortResult> {
    const { component } = input;
    need(component.variant !== "clean_room", "clean_room_port");
    const target = insideRoot(input.targetDir);
    const { dir, update } = await read(component, input.commitId, input.kind);
    const paths = update.files.filter((file) => file.unread !== "unsafe_name" && isImported(component, file.path)).map((file) => file.path);
    if (paths.length === 0) return { applied: { ok: false, files: [] }, update };
    const patch = await expect(dir, { kind: "diff_patch", ...range(component, input.commitId), paths }, "commit_unknown");
    const ok = await apply(target, patch);
    return { applied: { ok, files: ok ? paths : [] }, update };
  }

  return {
    snapshot,
    update: async (component: ComponentInput, commitId: string, kind: ChangeKind): Promise<Update> => (await read(component, commitId, kind)).update,
    trialPort,
  } satisfies UpstreamSource & Record<string, unknown>;
}
