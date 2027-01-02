// Адаптер SkillsPort поверх `bb.sdk.skills.list/listFiles/getContent` (P3C-05b, ADR-0004 B18, C-PORTS-1 1.3): только чтение.
// SDK 0.6.255 читает навыки рабочей области (`projectId` + `environmentId`), а порт их не несёт: область даёт внедряемый `workspace()` (композиция, P3C-06).
// ASSUMPTION (P3C-07, ADR4:P-1): основной файл навыка — `SKILL.md` относительно каталога навыка; запуском не проверено.
// P3C-05d: `getSkillFileContent` читает файл по пути. SDK 0.6.255, `bundled-types/bb-plugin-sdk.d.ts:22144-22147`
// (`SkillsArea.getContent(SkillContentArgs)` → `SkillContentResponse`, `:5943-5947`: только `content` и `revision`).
// Признака усечения хостом в ответе нет, поэтому усечение хостом не наблюдаемо; `truncated` ставится только при срезе
// адаптера по `SKILL_FILE_MAX_BYTES` (1 МиБ, по границе символа UTF-8).
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { resourceName, type ResourceSkill } from "../../core/domain/role-resources.ts";
import { adapterError, type AdapterResult, type CallOptions, type SkillFiles, type SkillSummary, type SkillsPort } from "../../core/ports/index.ts";
import type { SkillFileContent } from "../../core/ports/skills.ts";
import { createHostReader, type HostRead } from "./host-read.ts";

export interface SkillsSdk {
  readonly skills: Pick<PluginBbSdk["skills"], "list" | "listFiles" | "getContent">;
}

export interface SkillWorkspace {
  readonly projectId: string;
  readonly environmentId: string | null;
}

export interface SkillsAdapterDeps extends SkillsSdk {
  /** Рабочая область навыков; `null`, пустой `projectId` и исключение — `AdapterUnavailable`, хост не вызывается. */
  readonly workspace: () => SkillWorkspace | null | Promise<SkillWorkspace | null>;
  readonly defaultTimeoutMs?: number;
}

export const SKILL_MAIN_FILE = "SKILL.md";
/** Лимит содержимого файла навыка, байт UTF-8 (P3C-05d). Срез по границе знака; `truncated` — только по нему. */
const SKILL_FILE_MAX_BYTES = 1_048_576;
const DEFAULT_TIMEOUT_MS = 30_000;

const SkillListSchema = z.object({ skills: z.array(z.object({ id: z.string().min(1), name: z.string() })) });
const ResourceSkills = z.object({ skills: z.array(z.unknown()) });
const ResourceSkillRow = z.object({
  name: resourceName,
  scope: z.enum(["bb-builtin", "bb-project", "bb-user", "provider-project", "provider-user", "shared-project", "shared-user", "plugin"]),
  pluginId: resourceName.nullable(), providers: z.array(resourceName).optional(),
});

/** Каталог предлагает одно имя. Навык из выбранного проекта имеет приоритет над общим. */
export async function listWorkspaceSkills(
  sdk: { readonly skills: Pick<PluginBbSdk["skills"], "list"> }, read: HostRead, projectId: string, options?: CallOptions,
): Promise<ResourceSkill[] | null> {
  const answer = await read(options, (signal) => sdk.skills.list({ projectId, environmentId: null, signal }));
  const parsed = ResourceSkills.safeParse(answer.ok ? answer.value : undefined);
  if (!parsed.success) return null;
  const names = new Map<string, ResourceSkill>();
  for (const raw of parsed.data.skills) {
    const item = ResourceSkillRow.safeParse(raw).data;
    if (item === undefined) continue;
    const current = names.get(item.name);
    if (current === undefined || (item.scope.endsWith("-project") && !current.scope.endsWith("-project"))) names.set(item.name, item);
  }
  return [...names.values()];
}

const FilesSchema = z.object({ files: z.array(z.string()), truncated: z.boolean() });
const ContentSchema = z.object({ content: z.string() });

const fail = (error: ReturnType<typeof adapterError>): { ok: false; error: ReturnType<typeof adapterError> } => ({ ok: false, error });
const mismatch = (what: string) => fail(adapterError("AdapterUnavailable", `host response does not match the ${what}`));
const invalidSkillId = () => fail(adapterError("AdapterRejected", "invalid request: skillId", { beforeCreation: true, reason: "invalid_request" }));

interface Ctx {
  readonly deps: SkillsAdapterDeps;
  readonly read: HostRead;
}

async function workspaceOf(deps: SkillsAdapterDeps): Promise<{ ok: true; value: SkillWorkspace } | { ok: false; error: ReturnType<typeof adapterError> }> {
  try {
    const ws = await deps.workspace();
    if (ws !== null && typeof ws.projectId === "string" && ws.projectId.length > 0) {
      return { ok: true, value: { projectId: ws.projectId, environmentId: ws.environmentId } };
    }
  } catch {
    // источник области не отвечает — как «не определена»; текст исключения не передаётся
  }
  return fail(adapterError("AdapterUnavailable", "skills workspace is unknown"));
}

async function listSkills({ deps, read }: Ctx, options?: CallOptions): Promise<AdapterResult<SkillSummary[]>> {
  const ws = await workspaceOf(deps);
  if (!ws.ok) return ws;
  const raw = await read(options, (signal) => deps.skills.list({ ...ws.value, signal }));
  if (!raw.ok) return raw;
  const parsed = SkillListSchema.safeParse(raw.value);
  if (!parsed.success) return mismatch("skills list");
  return { ok: true, value: parsed.data.skills.map((s) => ({ id: s.id, name: s.name })) };
}

async function listSkillFiles({ deps, read }: Ctx, skillId: string, options?: CallOptions): Promise<AdapterResult<SkillFiles>> {
  if (skillId.length === 0) return invalidSkillId();
  const ws = await workspaceOf(deps);
  if (!ws.ok) return ws;
  const raw = await read(options, (signal) => deps.skills.listFiles({ ...ws.value, skillId, signal }));
  if (!raw.ok) return raw;
  const parsed = FilesSchema.safeParse(raw.value);
  if (!parsed.success) return mismatch("skill files list");
  return { ok: true, value: { files: parsed.data.files, truncated: parsed.data.truncated } };
}

async function getSkillContent({ deps, read }: Ctx, skillId: string, options?: CallOptions): Promise<AdapterResult<string>> {
  if (skillId.length === 0) return invalidSkillId();
  const ws = await workspaceOf(deps);
  if (!ws.ok) return ws;
  const raw = await read(options, (signal) => deps.skills.getContent({ ...ws.value, skillId, path: SKILL_MAIN_FILE, signal }));
  if (!raw.ok) return raw;
  const parsed = ContentSchema.safeParse(raw.value);
  return parsed.success ? { ok: true, value: parsed.data.content } : mismatch("skill content");
}

/** Путь в канонической относительной форме: без пустых, `.` и `..` сегментов, без `\`, NUL, ведущего `/` и буквы диска. */
function isCanonicalSkillPath(path: string): boolean {
  if (path.length === 0 || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  if (/[\\\u0000]/.test(path)) return false;
  return path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/** Срез текста по байтовому лимиту; откат до границы знака UTF-8 (продолжение знака — байт 10xxxxxx). */
function cutToBytes(text: string, maxBytes: number): { readonly text: string; readonly cut: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { text, cut: false };
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString("utf8"), cut: true };
}

/**
 * Сбой чтения содержимого: общий читатель кладёт текст исключения хоста в `message` и `originalDetail`, а он может нести
 * текст файла. Для содержимого сохраняется только класс; код статуса (например 404 → `AdapterRejected`) не трогается.
 */
const contentFailure = (error: ReturnType<typeof adapterError>): { ok: false; error: ReturnType<typeof adapterError> } =>
  error.code === "AdapterUnavailable" ? fail(adapterError("AdapterUnavailable", "skill file read failed")) : fail(error);

const invalidPath = () => fail(adapterError("AdapterRejected", "invalid request: path", { beforeCreation: true, reason: "invalid_request" }));
const notInSkill = () => fail(adapterError("AdapterRejected", "invalid request: path is not a file of the skill", { beforeCreation: true, reason: "invalid_request" }));

/** Файлы навыка (`listFiles`): путь должен точно совпасть с элементом; при урезанном списке — отказ, так как его нет наверняка. */
async function skillFiles({ deps, read }: Ctx, ws: SkillWorkspace, skillId: string, options: CallOptions | undefined): Promise<AdapterResult<SkillFiles>> {
  const raw = await read(options, (signal) => deps.skills.listFiles({ ...ws, skillId, signal }));
  if (!raw.ok) return raw;
  const parsed = FilesSchema.safeParse(raw.value);
  return parsed.success ? { ok: true, value: { files: parsed.data.files, truncated: parsed.data.truncated } } : mismatch("skill files list");
}

async function getSkillFileContent(ctx: Ctx, skillId: string, path: string, options?: CallOptions): Promise<AdapterResult<SkillFileContent>> {
  if (skillId.length === 0) return invalidSkillId();
  if (!isCanonicalSkillPath(path)) return invalidPath();
  const ws = await workspaceOf(ctx.deps);
  if (!ws.ok) return ws;
  const listed = await skillFiles(ctx, ws.value, skillId, options);
  if (!listed.ok) return listed;
  if (listed.value.truncated || !listed.value.files.includes(path)) return notInSkill();
  const raw = await ctx.read(options, (signal) => ctx.deps.skills.getContent({ ...ws.value, skillId, path, signal }));
  if (!raw.ok) return contentFailure(raw.error);
  const parsed = ContentSchema.safeParse(raw.value);
  if (!parsed.success) return mismatch("skill content");
  const cut = cutToBytes(parsed.data.content, SKILL_FILE_MAX_BYTES);
  return { ok: true, value: { content: cut.text, truncated: cut.cut } };
}

export function createSkillsAdapter(deps: SkillsAdapterDeps): SkillsPort {
  const ctx: Ctx = { deps, read: createHostReader({ defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS }) };
  return {
    listSkills: (options) => listSkills(ctx, options),
    listSkillFiles: (skillId, options) => listSkillFiles(ctx, skillId, options),
    getSkillContent: (skillId, options) => getSkillContent(ctx, skillId, options),
    getSkillFileContent: (skillId, path, options) => getSkillFileContent(ctx, skillId, path, options),
  };
}
