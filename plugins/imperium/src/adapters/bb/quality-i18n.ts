import { createHash } from "node:crypto";
import { z } from "zod";
import { IMPERIUM_QUALITY_PATH } from "../../core/domain/card-scope.ts";
import { I18N_RULE_TEXT, type I18nRule, type TranslationFinding } from "../../core/domain/quality-i18n.ts";
import type { QualityChangedPath, QualityMeasureReason } from "../../core/ports/quality-measure.ts";
import { MAX_CATALOG_BYTES, type QualityBlob } from "./quality-host.ts";
import { policyReason, qualityProfile, type QualityPolicyFile } from "./quality-policy-file.ts";
import { strictParse } from "./strict-json.ts";

const MAX_CHECKS = 4_000;
const locale = z.string().regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/);
const tags = z.array(locale).max(12);
const template = z.string().max(320).refine((path) =>
  path.split("{locale}").length === 2 && !/[\p{C}\\*?]/u.test(path) && !/[{}]/.test(path.replace("{locale}", ""))
  && path.split("/").every((part) => part !== "" && part !== "." && part !== ".."));
const section = z.strictObject({
  catalogs: z.array(template).min(1).max(8),
  sourceLocale: locale,
  requiredLocales: tags.min(1),
  fallbacks: z.record(locale, tags).default({}),
}).refine(({ catalogs, sourceLocale, requiredLocales, fallbacks }) =>
  new Set(catalogs).size === catalogs.length && requiredLocales.some((tag) => tag !== sourceLocale)
  && new Set([sourceLocale, ...requiredLocales, ...Object.keys(fallbacks), ...Object.values(fallbacks).flat()]).size <= 12);

const rustAnswer = z.object({
  i18n_rules_version: z.literal("3"),
  findings: z.array(z.object({
    id: z.string().regex(/^[a-f0-9]{32}$/), path: z.string().max(256), locale,
    rule: z.enum(Object.keys(I18N_RULE_TEXT) as I18nRule[]), kind: z.enum(["violation", "info"]),
  })),
});

type Policy = z.infer<typeof section>;
type Reader = (commit: string, path: string) => Promise<QualityBlob>;
type Messages = (readonly [string, string])[];
type Check = (op: "quality_i18n", payload: unknown) => unknown;

class CatalogGap extends Error {
  constructor(readonly path: string, readonly reason: QualityMeasureReason) {
    super(reason);
  }
}

function catalogEntries(value: unknown): readonly [string, unknown][] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("неверный каталог");
  const entries = Object.entries(value);
  if (entries.some(([part]) => part === "")) throw new Error("пустой ключ");
  return entries;
}

function appendMessages(value: unknown, key: string, out: Map<string, string>, depth = 0): void {
  if (key.length > 256 || depth > 32 || /[\p{C}]/u.test(key)) throw new Error("неверный ключ");
  if (typeof value === "string" && key !== "") {
    if (out.has(key)) throw new Error("повтор ключа");
    out.set(key, value);
    return;
  }
  for (const [part, child] of catalogEntries(value)) {
    appendMessages(child, key === "" ? part : `${key}.${part}`, out, depth + 1);
  }
}

function catalogMessages(path: string, blob: QualityBlob): Messages | undefined {
  if (blob.kind === "missing") return undefined;
  if (blob.kind !== "text") throw new CatalogGap(path, blob.kind);
  const bytes = Buffer.from(blob.text, "utf8");
  if (bytes.length > MAX_CATALOG_BYTES) throw new CatalogGap(path, "too_large");
  try {
    const out = new Map<string, string>();
    appendMessages(strictParse(bytes, MAX_CATALOG_BYTES), "", out);
    return [...out];
  } catch {
    throw new CatalogGap(path, "catalog_invalid");
  }
}

async function readCatalog(read: Reader, commit: string, path: string): Promise<Messages | undefined> {
  if (!path.toLowerCase().endsWith(".json")) throw new CatalogGap(path, "catalog_format");
  const blob = await read(commit, path).catch(() => { throw new CatalogGap(path, "tool_error"); });
  return catalogMessages(path, blob);
}

function pathsFor(policy: Policy, pattern: string): Map<string, string> {
  const localizations = new Set([policy.sourceLocale, ...policy.requiredLocales, ...Object.values(policy.fallbacks).flat()]);
  return new Map([...localizations].map((tag) => [tag, pattern.replace("{locale}", tag)]));
}

type Gap = { readonly path: string; readonly reason: QualityMeasureReason };

interface Catalogs {
  readonly messages: Map<string, Messages>;
  readonly gaps: Gap[];
  readonly unavailable: Set<string>;
  readonly missing: Set<string>;
}

async function catalogsAt(read: Reader, commit: string, paths: Map<string, string>, source: string, replacement?: Messages): Promise<Catalogs> {
  const catalogs: Catalogs = { messages: new Map(), gaps: [], unavailable: new Set(), missing: new Set() };
  for (const [locale, path] of paths) {
    try {
      const messages = await readCatalog(read, commit, path);
      if (messages === undefined) {
        catalogs.missing.add(locale);
        if (locale === source) throw new CatalogGap(path, "catalog_missing");
      }
      catalogs.messages.set(locale, messages ?? []);
    } catch (error) {
      if (!(error instanceof CatalogGap)) throw error;
      catalogs.gaps.push({ path, reason: error.reason });
      catalogs.unavailable.add(locale);
      if (locale !== source) continue;
      if (replacement === undefined) break;
      // При починке исходника сравниваем остальные локали с одним и тем же эталоном.
      catalogs.messages.set(source, replacement);
    }
  }
  return catalogs;
}

function checked(check: Check, policy: Policy, catalogs: Catalogs, paths: Map<string, string>, baseline: boolean): TranslationFinding[] {
  const { sourceLocale, requiredLocales, fallbacks } = policy;
  const { messages, unavailable } = catalogs;
  const unknownFallback = new Set(baseline ? [] : Object.keys(fallbacks).filter((tag) => fallbacks[tag]!.some((locale) => unavailable.has(locale))));
  const activeFallbacks = Object.fromEntries(Object.entries(fallbacks).filter(([tag]) => !unknownFallback.has(tag)));
  const fallbackToSource = Object.values(activeFallbacks).some((tags) => tags.includes(sourceLocale));
  const locales = Object.fromEntries([...messages].filter(([tag]) => tag !== sourceLocale || fallbackToSource));
  const result = rustAnswer.parse(check("quality_i18n", {
    source: { locale: sourceLocale, messages: messages.get(sourceLocale)! }, locales,
    required_locales: requiredLocales.filter((tag) => !unavailable.has(tag)), source_locale: sourceLocale, fallbacks: activeFallbacks,
  }));
  return result.findings.filter(({ rule, locale: tag }) => rule !== "i18n_missing_key" || !unknownFallback.has(tag))
    .map(({ path: key, locale: tag, id, rule, kind }) => {
      const path = paths.get(tag);
      if (path === undefined) throw new Error("неизвестная локаль");
      return { id: createHash("sha256").update(id).update("\0").update(path).digest("hex").slice(0, 32), path, key, locale: tag, rule, kind };
    });
}

const exceeded = (error: unknown) => error instanceof Error && "code" in error && error.code === "limit_exceeded";

interface Group {
  readonly pattern: string;
  readonly paths: Map<string, string>;
}

function checkGroup(check: Check, policy: Policy, catalogs: Catalogs, group: Group, remaining: number, baseline: boolean) {
  try {
    const findings = checked(check, policy, catalogs, group.paths, baseline);
    if (findings.length <= remaining) return { findings, files: catalogs.messages.size };
    return { gap: { path: group.pattern, reason: "catalog_limit" as const } };
  } catch (error) {
    return { gap: { path: group.pattern, reason: exceeded(error) ? "catalog_limit" as const : "tool_error" as const } };
  }
}

interface Measurement {
  checks: number;
  files: number;
  readonly findings: TranslationFinding[];
  readonly gaps: Gap[];
}

const newMeasurement = (): Measurement => ({ checks: 0, files: 0, findings: [], gaps: [] });

function measureGroup(check: Check, policy: Policy, out: Measurement, catalogs: Catalogs, group: Group, baseline: boolean): TranslationFinding[] {
  out.gaps.push(...catalogs.gaps);
  if (!catalogs.messages.has(policy.sourceLocale)) return [];
  const checks = [...catalogs.messages].reduce((count, [tag, table]) =>
    count + table.length * (tag === policy.sourceLocale ? policy.requiredLocales.length : 1), 0);
  if (out.checks + checks > MAX_CHECKS) {
    out.gaps.push({ path: group.pattern, reason: "catalog_limit" });
    return [];
  }
  out.checks += checks;
  const result = checkGroup(check, policy, catalogs, group, MAX_CHECKS - out.findings.length, baseline);
  if (result.gap) {
    out.gaps.push(result.gap);
    return [];
  }
  out.files += result.files;
  out.findings.push(...result.findings);
  return result.findings;
}

function commonFindings(findings: readonly TranslationFinding[], current: Catalogs, base: Catalogs, earlier: readonly TranslationFinding[]) {
  const old = new Set(earlier.map(({ id }) => id));
  return findings.filter(({ id, locale }) => {
    if (base.unavailable.has(locale)) return false;
    if (base.missing.has(locale)) return current.missing.has(locale);
    return old.has(id);
  });
}

function changedCatalogs(group: Group, changed: readonly string[]): boolean {
  return [...group.paths.values()].some((path) => changed.some((name) => path === name || path.startsWith(name + "/")));
}

const policyGap = (reason: QualityMeasureReason) => ({ gaps: [{ path: IMPERIUM_QUALITY_PATH, reason }] });

export async function measureI18n(read: Reader, check: Check, file: QualityPolicyFile, base: string, head: string, changed: readonly QualityChangedPath[]) {
  const value = qualityProfile(file, "i18n");
  if (value.reason !== undefined) return policyGap(value.reason);
  if (value.section === undefined) return undefined;
  const parsed = section.safeParse(value.section);
  if (!parsed.success) return policyGap(policyReason(parsed.error));
  return compareCatalogs(read, check, parsed.data, base, head, changed);
}

async function compareCatalogs(read: Reader, check: Check, policy: Policy, base: string, head: string, changed: readonly QualityChangedPath[]) {
  const names = changed.flatMap(({ path, previous }) => previous === null ? [path] : [path, previous]);
  const current = newMeasurement();
  const previous = newMeasurement();
  const debts: TranslationFinding[] = [];
  for (const pattern of policy.catalogs) {
    const group = { pattern, paths: pathsFor(policy, pattern) };
    const catalogs = await catalogsAt(read, head, group.paths, policy.sourceLocale);
    const findings = measureGroup(check, policy, current, catalogs, group, false);
    if (findings.length === 0) continue;
    if (!changedCatalogs(group, names)) {
      debts.push(...findings);
      continue;
    }
    const earlier = await catalogsAt(read, base, group.paths, policy.sourceLocale, catalogs.messages.get(policy.sourceLocale));
    const measured = measureGroup(check, policy, previous, earlier, group, true);
    debts.push(...commonFindings(findings, catalogs, earlier, measured));
  }
  return { gaps: current.gaps, translations: { base: debts, head: current.findings, files: current.files } };
}
