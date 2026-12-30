export type GitSetting = readonly [key: string, value: string | null];

// Git 2.55: эти разделы не запускают обработчики в используемых формах команд. Обслуживание отключено ниже.
const SAFE_SECTIONS = new Set("branch gc fetch pull push user author committer color advice init rerere maintenance commit tag log status lfs".split(" "));
// Эти разделы обрабатываем по своим правилам даже в версиях Git с неполной справкой.
const CHECKED_SECTIONS = new Set("core credential diff extensions filter gpg hook http include includeif index merge protocol remote submodule url alias".split(" "));

const OFF = /^(?:false|no|off|0|)$/i;
export const configOn = (value: string | null): boolean => value === null || !OFF.test(value);

/** Последняя пустая запись сбрасывает помощников у Git, запущенного любым потомком команды. */
export function withoutGitCredentialHelpers<T extends Record<string, string | undefined>>(env: T) {
  const parsed = Number(env["GIT_CONFIG_COUNT"] ?? "0");
  const at = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  return {
    ...env, GIT_CONFIG_COUNT: String(at + 1), [`GIT_CONFIG_KEY_${at}`]: "credential.helper",
    [`GIT_CONFIG_VALUE_${at}`]: "", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "/usr/bin/false",
  };
}

// githooks(5): ключи событий отключают и файловые, и настроенные через hook.*.command хуки.
const HOOK_EVENTS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg",
  "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-receive", "update",
  "proc-receive", "post-receive", "post-update", "reference-transaction", "push-to-checkout", "pre-auto-gc",
  "post-rewrite", "sendemail-validate", "fsmonitor-watchman", "p4-changelist", "p4-prepare-changelist",
  "p4-post-changelist", "p4-pre-submit", "post-index-change",
];

/** Общие параметры команд Git, включая чтение и запись. */
export const COMMON_GIT_OVERRIDES = [
  "core.hooksPath=/dev/null", "core.fsmonitor=false", "core.commitGraph=false", "core.quotePath=false",
  "core.attributesFile=/dev/null", "core.excludesFile=/dev/null", "core.ignoreStat=false",
  "credential.helper=",
  "core.whitespace=blank-at-eol,blank-at-eof,space-before-tab", "core.abbrev=no", "index.sparse=false",
  "color.ui=false", "color.diff=false", "color.status=false",
  "commit.gpgSign=false", "commit.cleanup=whitespace", "log.showSignature=false", "status.renames=true",
  "merge.verifySignatures=false", "merge.renormalize=false", "merge.default=text", "merge.conflictStyle=merge",
  "merge.renames=true", "merge.renameLimit=7000", "merge.directoryRenames=conflict", "merge.autoStash=false", "merge.log=false",
  "diff.ignoreSubmodules=none", "diff.renames=true", "diff.renameLimit=1000", "diff.algorithm=myers", "diff.indentHeuristic=true",
  "diff.relative=false", "diff.submodule=short", "diff.context=3", "diff.interHunkContext=0", "diff.mnemonicPrefix=false",
  "diff.noPrefix=false", "diff.srcPrefix=a/", "diff.dstPrefix=b/",
  "rerere.enabled=false", "submodule.recurse=false", "maintenance.auto=false", "gc.auto=0",
  ...HOOK_EVENTS.map((event) => `hook.${event}.enabled=false`),
];

export const LOCAL_GIT_OVERRIDES = [...COMMON_GIT_OVERRIDES, "protocol.allow=never", "advice.graftFileDeprecated=false"];
const OVERRIDDEN = new Set(LOCAL_GIT_OVERRIDES.map((entry) => entry.slice(0, entry.indexOf("=")).toLowerCase()));

// Редакторы и пейджеры отключены, для diff заданы --no-ext-diff и --no-textconv. Сетевых команд в рабочем репозитории нет.
const SAFE_KEYS = new Set([
  "core.bare", "core.repositoryformatversion", "core.filemode", "core.logallrefupdates", "core.ignorecase",
  "core.precomposeunicode", "core.autocrlf", "core.eol", "core.safecrlf", "core.symlinks", "core.protecthfs", "core.protectntfs",
  "core.editor", "core.pager", "core.askpass", "core.sshcommand", "core.gitproxy", "core.alternaterefscommand",
  "core.alternaterefsprefixes", "core.fsmonitorhookversion", "core.sparsecheckoutcone",
  "extensions.worktreeconfig", "extensions.objectformat",
  "merge.ff", "merge.stat", "merge.verbosity", "merge.defaulttoupstream", "merge.branchdesc", "merge.suppressdest",
  "merge.tool", "merge.guitool", "diff.external", "diff.trustexitcode", "diff.tool", "diff.guitool",
  "remote.pushdefault", "protocol.version", "submodule.active",
  "gpg.program", "gpg.format", "gpg.mintrustlevel", "gpg.openpgp.program", "gpg.x509.program", "gpg.ssh.program",
  "gpg.ssh.allowedsignersfile", "gpg.ssh.revocationfile", "gpg.ssh.defaultkeycommand",
]);

const SAFE_SUBSECTION = [
  /^diff\.\*\.(?:command|textconv|cachetextconv|trustexitcode)$/,
  /^credential\.(?:\*\.)?(?:helper|username|usehttppath|interactive|protectprotocol|sanitizeprompt)$/,
  /^remote\.\*\.(?:url|pushurl|fetch|push|mirror|skipdefaultupdate|skipfetchall|receivepack|uploadpack|tagopt|vcs|prune|prunetags|proxy|proxyauthmethod|gh-resolved)$/,
  /^http\.(?:\*\.)?(?:proxy|proxyauthmethod|sslverify|sslcert|sslkey|sslcainfo|sslcapath|extraheader|version|followredirects)$/,
  /^protocol\.\*\.allow$/,
  /^url\.\*\.pushinsteadof$/,
  /^submodule\.\*\.(?:url|branch|fetchrecursesubmodules|active)$/,
];

const CONDITIONAL: ReadonlyMap<string, readonly [string, (value: string | null) => boolean]> = new Map([
  ["core.sparsecheckout", ["core.sparseCheckout", configOn]],
  ["extensions.relativeworktrees", ["extensions.relativeWorktrees", configOn]],
  ["extensions.refstorage", ["extensions.refStorage", (value) => value !== "files"]],
  ["remote.*.promisor", ["remote.*.promisor", configOn]],
]);

const NAMED_REFUSALS: ReadonlyMap<string, string> = new Map([
  ["includeif.*.path", "includeIf.*.path"],
  ["extensions.partialclone", "extensions.partialClone"],
  ["branch.*.mergeoptions", "branch.*.mergeOptions"],
  ["url.*.insteadof", "url.*.insteadOf"],
  ["gc.recentobjectshook", "gc.recentObjectsHook"],
]);

export const configSection = (key: string): string => key.slice(0, key.indexOf("."));
export const hasSectionPolicy = (section: string): boolean => CHECKED_SECTIONS.has(section) || SAFE_SECTIONS.has(section);

/** Git выводит по одному ключу на строку, затем подсказку о полной справке. */
export function configHelpSections(stdout: string): ReadonlySet<string> | undefined {
  const sections = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line === "" || line === "'git help config' for more information") continue;
    const section = /^(?:hasconfig:)?([a-z][a-z0-9-]*)\.[^\s]+$/i.exec(line)?.[1];
    if (section === undefined) return undefined;
    sections.add(section.toLowerCase());
  }
  return sections.has("core") && sections.has("remote") ? sections : undefined;
}

/** Git сохраняет регистр и допускает точки в подразделе. Подраздел и значение могут содержать секреты. */
export function settingPattern(key: string): string {
  const section = key.indexOf(".");
  const option = key.lastIndexOf(".");
  return section === option ? key : `${key.slice(0, section)}.*.${key.slice(option + 1)}`;
}

export function blockedSetting([key, value]: GitSetting): string | undefined {
  const pattern = settingPattern(key);
  const known = NAMED_REFUSALS.get(pattern);
  if (known !== undefined) return known;
  const conditional = CONDITIONAL.get(pattern);
  if (conditional !== undefined) return conditional[1](value) ? conditional[0] : undefined;
  const section = configSection(key);
  if (section === "alias") return "alias.*";
  if (section === "hook") return pattern;
  if (SAFE_SECTIONS.has(section) || OVERRIDDEN.has(key) || SAFE_KEYS.has(key)) return undefined;
  return SAFE_SUBSECTION.some((allowed) => allowed.test(pattern)) ? undefined : pattern;
}
