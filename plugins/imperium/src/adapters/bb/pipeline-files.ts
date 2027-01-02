// К6 (T1575): файл стадии читается из рабочей копии треда на машине проекта — только внутри её корня.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { StageFile } from "../../core/orchestration/pipeline/plans.ts";
import type { Machine } from "../../core/orchestration/pipeline/driver.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";
import { createHostReader } from "./host-read.ts";
import { isProjectGone } from "./projects.ts";
import { passportFiles, passportLock } from "../../core/domain/project-passport.ts";
import { QUALITY_READ_BATCH, qualityHostContract } from "./quality-host.ts";

const Source = z.object({ type: z.literal("local_path"), hostId: z.string().min(1), path: z.string().min(1), isDefault: z.boolean().optional() });
const Sources = z.object({ sources: z.array(z.unknown()) });
export type ProjectSource = z.infer<typeof Source>;

function localSource(sources: unknown[]): ProjectSource | undefined {
  const local = sources.flatMap(source => Source.safeParse(source).data ?? []);
  return local.find(source => source.isDefault === true) ?? local[0];
}

export async function projectSource(sdk: BbPluginApi["sdk"], projectId: string, signal?: AbortSignal): Promise<ProjectSource | undefined> {
  const { sources } = Sources.parse(await sdk.projects.get({ projectId, ...(signal ? { signal } : {}) }));
  return localSource(sources);
}

/** Не сохраняем абсолютный путь из настроек BB в записи заявки. */
export const projectSourceKey = ({ hostId, path }: ProjectSource): string => sha256Hex(JSON.stringify([hostId, path]));

const ProjectLocation = Sources.extend({ id: z.string().min(1) });
const readLocation = createHostReader({ defaultTimeoutMs: 5_000 });

async function readProjectLocation(sdk: BbPluginApi["sdk"], projectId: string, signal: AbortSignal) {
  const found = await readLocation({ signal }, async inner => {
    try { return { project: await sdk.projects.get({ projectId, signal: inner }) }; }
    catch (error) {
      if (isProjectGone(error) || (error as { status?: unknown } | null)?.status === 410) return null;
      throw error;
    }
  });
  return found.ok ? found.value === null ? null : ProjectLocation.safeParse(found.value.project).data : undefined;
}

/** Для графа только явный отказ BB подтверждает потерю проекта. */
export async function graphProjectSource(sdk: BbPluginApi["sdk"], projectId: string, signal: AbortSignal): Promise<ProjectSource | null | undefined> {
  const found = await readProjectLocation(sdk, projectId, signal);
  if (found === null) return null;
  return found?.id === projectId ? localSource(found.sources) : undefined;
}

/** null — потеря подтверждена хостом, undefined — результата чтения нет. */
export async function introductionSource(sdk: BbPluginApi["sdk"], projectId: string, key: string | undefined, signal: AbortSignal): Promise<ProjectSource | null | undefined> {
  const found = await readProjectLocation(sdk, projectId, signal);
  if (found == null) return found;
  if (found.id !== projectId) return null;
  const source = localSource(found.sources);
  return source === undefined || (key !== undefined && projectSourceKey(source) !== key) ? null : source;
}

const missing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "ENOENT";

/** `undefined` — host не ответил: повторит следующий проход. */
export const pipelineFile = (bb: Pick<BbPluginApi, "sdk">) => async (hostId: string, root: string, path: string): Promise<StageFile | undefined> => {
  try {
    const file = await bb.sdk.files.read({ hostId, rootPath: root, path: `${root.replace(/\/+$/, "")}/${path}` });
    return file.contentEncoding === "utf8" ? { kind: "text", text: file.content } : { kind: "unreadable" };
  } catch (error) {
    return missing(error) ? { kind: "missing" } : undefined;
  }
};

/** У отмеченных заявок читается только содержимое закреплённой версии Git. */
export const pipelineBlob = (bb: Pick<BbPluginApi, "hosts">, oversizedIsUnreadable = false) =>
  async ({ hostId, repository }: Machine, commit: string, path: string, resultFile?: true): Promise<StageFile | undefined> => {
    try {
      const host = bb.hosts.experimental_client({ contract: qualityHostContract });
      const result = await host.call("qualityRead", { repository, commit, path, resultFile }, { hostId, timeoutMs: 15_000 });
      const parsed = qualityHostContract.qualityRead.output.safeParse(result);
      if (!parsed.success || !parsed.data.ok) return undefined;
      const { blob } = parsed.data;
      if (blob.kind === "text") return blob;
      if (blob.kind !== "too_large" || resultFile || oversizedIsUnreadable) return { kind: blob.kind === "missing" ? "missing" : "unreadable" };
    } catch { return undefined; }
  };

export const pipelinePassportFiles = (bb: Pick<BbPluginApi, "hosts">) =>
  async ({ hostId, repository }: { hostId: string; repository: string }, commit: string): Promise<ReadonlyMap<string, string> | undefined> => {
    const client = bb.hosts.experimental_client({ contract: qualityHostContract });
    const files = new Map<string, string>();
    for (let at = 0; at < passportFiles.length; at += QUALITY_READ_BATCH) {
      const paths = passportFiles.slice(at, at + QUALITY_READ_BATCH);
      const raw = await client.call("qualityReadBatch", { repository, commit, paths }, { hostId, timeoutMs: 15_000 }).catch(() => undefined);
      const result = qualityHostContract.qualityReadBatch.output.safeParse(raw);
      if (!result.success || !result.data.ok || result.data.blobs.length !== paths.length || result.data.blobs.some(blob => blob === null)) return undefined;
      result.data.blobs.forEach((blob, index) => {
        const path = paths[index]!;
        if (blob?.kind === "text") files.set(path, blob.text);
        else if (passportLock.has(path) && (blob?.kind === "binary" || blob?.kind === "too_large")) files.set(path, "");
      });
    }
    return files;
  };
