// Адаптер ProjectsPort поверх `bb.sdk.projects.list/get` (P3C-05b, ADR-0004 B18, C-PORTS-1 1.3): только чтение.
// ASSUMPTION (P3C-07): `projects.list()` без `includePersonal` — состав (личные проекты) определяет хост; запуском не проверено.
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { adapterError, type AdapterResult, type CallOptions, type ProjectSummary, type ProjectsPort } from "../../core/ports/index.ts";
import { createHostReader, type HostRead } from "./host-read.ts";

export interface ProjectsSdk {
  readonly projects: Pick<PluginBbSdk["projects"], "list" | "get">;
}

export interface ProjectsAdapterDeps extends ProjectsSdk {
  readonly defaultTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const ProjectSchema = z.object({ id: z.string().min(1), name: z.string() });
const ProjectListSchema = z.array(ProjectSchema);

const unavailable = (what: string) => ({ ok: false, error: adapterError("AdapterUnavailable", `host response does not match the ${what}`) }) as const;

/** 404 проекта (не «маршрута»: метод у хоста есть, проекта нет). */
export function isProjectGone(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return Reflect.get(error, "status") === 404 && Reflect.get(error, "code") !== "route_not_found";
}

interface Ctx {
  readonly deps: ProjectsAdapterDeps;
  readonly read: HostRead;
}

async function listProjects({ deps, read }: Ctx, options?: CallOptions): Promise<AdapterResult<ProjectSummary[]>> {
  const raw = await read(options, (signal) => deps.projects.list({ signal }));
  if (!raw.ok) return raw;
  const parsed = ProjectListSchema.safeParse(raw.value);
  if (!parsed.success) return unavailable("projects list");
  return { ok: true, value: parsed.data.map((p) => ({ id: p.id, name: p.name })) };
}

async function getProject({ deps, read }: Ctx, projectId: string, options?: CallOptions): Promise<AdapterResult<ProjectSummary | null>> {
  if (projectId.length === 0) {
    return { ok: false, error: adapterError("AdapterRejected", "invalid request: projectId", { beforeCreation: true, reason: "invalid_request" }) };
  }
  const raw = await read<unknown>(options, async (signal) => {
    try {
      return await deps.projects.get({ projectId, signal });
    } catch (e) {
      if (isProjectGone(e)) return null;
      throw e;
    }
  });
  if (!raw.ok) return raw;
  if (raw.value === null) return { ok: true, value: null };
  const parsed = ProjectSchema.safeParse(raw.value);
  // Хост вернул другой проект — не выдаётся за запрошенный.
  if (!parsed.success || parsed.data.id !== projectId) return unavailable("project");
  return { ok: true, value: { id: parsed.data.id, name: parsed.data.name } };
}

export function createProjectsAdapter(deps: ProjectsAdapterDeps): ProjectsPort {
  const ctx: Ctx = { deps, read: createHostReader({ defaultTimeoutMs: deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS }) };
  return {
    listProjects: (options) => listProjects(ctx, options),
    getProject: (projectId, options) => getProject(ctx, projectId, options),
  };
}
