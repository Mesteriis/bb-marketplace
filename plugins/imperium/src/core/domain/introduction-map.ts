import { z } from "zod";
import { MAX_PARTS, type ExcludedFile, type Part } from "./introduction.ts";
import { clipped, reportIssue } from "./report-text.ts";
import { size } from "./utf8-size.ts";

/** Предел карты в файле экспорта. */
export const MAX_PROJECT_MAP_BYTES = 1024 * 1024;
/** Ограничен текст агентов. Списки файлов подставляет код, и большой репозиторий не должен срывать готовую заявку. */
export const MAX_READ_REPORT_BYTES = 64 * 1024;
export const MAX_MAP_REPORT_BYTES = 256 * 1024;
const MAX_STORED_MAP_BYTES = 32 * 1024 * 1024;
const MAX_STORED_PATHS = 200_000;
const text = (max: number) => z.string().min(1).refine(value => value.length <= max || [...value].length <= max);
const path = z.string().min(1);
const key = z.string().min(1).max(64);
const unreadRows = z.array(z.strictObject({ path, reason: text(300) }));
const partContent = z.strictObject({
  purpose: text(1500), mainFiles: z.array(path).max(12), dependsOn: z.array(key).max(MAX_PARTS), tests: z.array(path).max(20_000),
});
const mapPart = partContent.extend({ key, title: text(16_000), paths: z.array(path).max(MAX_STORED_PATHS) });
/** Отчёт агента читается мягче, чем хранится: лишние поля отбрасываются, длинное укорачивается. */
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).optional().transform(rows => (rows ?? []).slice(0, max));
const sentPart = z.object({ purpose: clipped(1500), mainFiles: list(path, 1000), dependsOn: list(key, 1000), tests: list(path, 20_000) });
const sentUnread = z.array(z.object({ path, reason: clipped(300) })).max(20_000).optional();
const readReport = sentPart.extend({ unread: sentUnread });
const command = text(2000).nullable();
const fields = {
  overview: text(6000),
  howTo: z.strictObject({ build: command, run: command, check: command, install: command }),
  external: z.array(text(300)).max(50),
};
const storedMap = z.strictObject({ ...fields, parts: z.array(mapPart).max(MAX_PARTS), unread: unreadRows.max(MAX_STORED_PATHS) });
export const projectMapShape = storedMap.refine(map => size(JSON.stringify(map)) <= MAX_STORED_MAP_BYTES, { path: ["map"] });
const sentCommand = z.union([z.literal("").transform(() => null), clipped(2000)]).nullish().transform(value => value ?? null);
const mapReport = z.object({
  overview: clipped(6000), parts: z.record(key, sentPart),
  howTo: z.object({ build: sentCommand, run: sentCommand, check: sentCommand, install: sentCommand }),
  external: list(clipped(300), 50), unread: sentUnread,
});

export type MapPart = z.infer<typeof mapPart>;
export type ProjectMap = z.infer<typeof storedMap>;
export type ReadReport = z.infer<typeof readReport>;
export type MapReport = z.infer<typeof mapReport>;
type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly field: string; readonly hint: string };
const invalid = (field: string, hint: string): Parsed<never> => ({ ok: false, field, hint });

export const readReportFormat = '{"purpose":"Принимает файлы","mainFiles":["src/app.ts"],"dependsOn":["storage"],"tests":["src/tests/"],"unread":[{"path":"src/input.ts","reason":"Файл не открылся"}]}';
export const mapReportFormat = '{"overview":"Файловый архив","parts":{"app":{"purpose":"Принимает файлы","mainFiles":["src/app.ts"],"dependsOn":["storage"],"tests":["src/tests/"]}},"howTo":{"build":null,"run":null,"check":null,"install":null},"external":[],"unread":[]}';

function shape<T>(schema: z.ZodType<T>, value: unknown): Parsed<T> {
  const found = schema.safeParse(value);
  if (found.success) return { ok: true, value: found.data };
  const { field, hint } = reportIssue(found.error);
  return invalid(field, hint);
}

const tooLarge = (field: string, bytes: number) => invalid(field, `отчёт больше ${bytes / 1024} КиБ, сократи тексты`);

interface Known {
  readonly keys: ReadonlySet<string>;
  readonly paths: ReadonlySet<string>;
  readonly folders: ReadonlySet<string>;
}

function known(parts: readonly Part[]): Known {
  const paths = new Set(parts.flatMap(part => part.paths));
  const folders = new Set<string>();
  for (const path of paths) for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) folders.add(path.slice(0, at + 1));
  return { keys: new Set(parts.map(({ key }) => key)), paths, folders };
}

/** Ссылка в никуда бесполезна читателю, но отчёт из-за неё не гибнет. Тесты части часто лежат в другой части. */
function resolved(sent: z.infer<typeof sentPart>, own: Part, { keys, paths, folders }: Known): z.infer<typeof partContent> {
  const files = new Set(own.paths);
  const once = (rows: readonly string[], fits: (row: string) => boolean) => [...new Set(rows)].filter(fits);
  return {
    purpose: sent.purpose, mainFiles: once(sent.mainFiles, path => files.has(path)).slice(0, 12),
    dependsOn: once(sent.dependsOn, key => key !== own.key && keys.has(key)).slice(0, MAX_PARTS),
    tests: once(sent.tests, path => paths.has(path) || folders.has(path)),
  };
}

const unreadOf = (sent: z.infer<typeof sentUnread>, paths: ReadonlySet<string>) =>
  sent === undefined ? {} : { unread: sent.filter(({ path }) => paths.has(path)) };

export function readReportValue(value: unknown, expected: Part, allParts: readonly Part[]): Parsed<ReadReport> {
  const next = shape(readReport, value);
  if (!next.ok) return next;
  if (size(JSON.stringify(next.value)) > MAX_READ_REPORT_BYTES) return tooLarge("read", MAX_READ_REPORT_BYTES);
  return { ok: true, value: { ...resolved(next.value, expected, known(allParts)), ...unreadOf(next.value.unread, new Set(expected.paths)) } };
}

export function mapReportValue(value: unknown, parts: readonly Part[], excluded: readonly ExcludedFile[]): Parsed<MapReport> {
  const next = shape(mapReport, value);
  if (!next.ok) return next;
  if (size(JSON.stringify(next.value)) > MAX_MAP_REPORT_BYTES) return tooLarge("map", MAX_MAP_REPORT_BYTES);
  const all = known(parts);
  const { parts: sent, unread: missing, ...rest } = next.value;
  const own = parts.flatMap(part => Object.hasOwn(sent, part.key) ? [[part.key, resolved(sent[part.key]!, part, all)] as const] : []);
  const readable = new Set(all.paths);
  for (const { path } of excluded) readable.delete(path);
  return { ok: true, value: { ...rest, parts: Object.fromEntries(own), ...unreadOf(missing, readable) } };
}

function decode(source: string): unknown {
  try {
    return JSON.parse(source) as unknown;
  } catch {
    return undefined;
  }
}

export const parseReadReport = (source: string, part: Part, allParts: readonly Part[]): Parsed<ReadReport> =>
  size(source) > MAX_READ_REPORT_BYTES ? tooLarge("read", MAX_READ_REPORT_BYTES) : readReportValue(decode(source), part, allParts);
export const parseMapReport = (source: string, parts: readonly Part[], excluded: readonly ExcludedFile[]): Parsed<MapReport> =>
  size(source) > MAX_MAP_REPORT_BYTES ? tooLarge("map", MAX_MAP_REPORT_BYTES) : mapReportValue(decode(source), parts, excluded);

export interface ProjectMapView {
  readonly bindingId: string | null;
  readonly checked: boolean;
  readonly saved: {
    readonly commit: string;
    readonly createdAt: number;
    readonly map: ProjectMap;
    readonly stale: readonly string[];
    readonly incomplete: boolean;
    readonly fingerprint: string | null;
  } | null;
}
