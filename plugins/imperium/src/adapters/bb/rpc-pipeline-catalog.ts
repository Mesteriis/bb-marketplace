// К10 (T1575): чтения конвейеров для панели. Конвейер — настройка всего узла: право то же, что у экрана «Агенты».
import { z } from "zod";
import { CATALOG_UNAVAILABLE } from "../../core/application/view/roster-roles.ts";
import { INVALID_INPUT } from "../../core/application/view/journal-read.ts";
import { readPipelineRows, readPipelineView, type BuiltinMissing } from "../../core/application/view/pipelines-read.ts";
import { hasNewBuiltin, readBuiltin } from "../../core/orchestration/pipeline/builtin-catalog.ts";
import { BUILTIN_IDS, type BuiltinId } from "../../core/orchestration/pipeline/seed.ts";
import type { ModelCatalog } from "../../core/ports/roster.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { RpcMethod } from "./panel.ts";

const One = z.strictObject({ pipelineId: z.string(), version: z.number().int().min(1).optional(), builtin: z.literal(true).optional() });
const NOT_FOUND = { ok: false, code: "not_found" } as const;

function selected(reader: SqlReader, { pipelineId, version, builtin }: z.output<typeof One>, catalog: ModelCatalog | null) {
  if (builtin !== true) return readPipelineView(reader, pipelineId, version, catalog);
  const definition = readBuiltin(reader, pipelineId, catalog);
  return definition === undefined ? null : readPipelineView(reader, pipelineId, undefined, catalog, definition);
}

function catalogMissing(pipeline: NonNullable<ReturnType<typeof selected>>, catalog: ModelCatalog | null) {
  if (catalog === null) return true;
  return pipeline.stages.some(({ roles, verify }) =>
    roles.some(({ model }) => catalog.unreadable.includes(model.providerId)) ||
    verify.some((step) => step.kind === "agent" && catalog.unreadable.includes(step.model.providerId)));
}

/** `builtin` сохраняет прежний ответ для «Разработки», `builtinGaps` содержит отказы каждого посева. */
export function catalogReads(
  context: TransportsContext, sources: { builtin: (id: BuiltinId) => BuiltinMissing | null; models: () => Promise<ModelCatalog | null> },
  permitted: (reader: SqlReader, name: string) => boolean,
): Record<"view.pipelines" | "view.pipeline", RpcMethod> {
  const { uow } = context.storage;
  return {
    "view.pipelines": () => uow.read((reader) => {
      if (!permitted(reader, "view.pipelines")) return NOT_FOUND;
      const pipelines = readPipelineRows(reader, (id, version) => hasNewBuiltin(reader, id, version));
      const installed = new Set(pipelines.map(({ pipelineId }) => pipelineId));
      const builtin = installed.has("development") ? null : sources.builtin("development");
      const builtinGaps = BUILTIN_IDS.filter((id) => !installed.has(id)).flatMap((pipelineId) => {
        const gap = pipelineId === "development" ? builtin : sources.builtin(pipelineId);
        return gap === null ? [] : [{ pipelineId, ...gap }];
      });
      return { ok: true, value: { pipelines, builtin, builtinGaps } };
    }),
    "view.pipeline": async (input) => {
      const request = One.safeParse(input);
      if (!request.success) return INVALID_INPUT;
      const allowed = () => uow.read((reader) => permitted(reader, "view.pipeline"));
      if (!allowed()) return NOT_FOUND;
      const catalog = await sources.models().catch(() => null);
      return uow.read((reader) => {
        if (!permitted(reader, "view.pipeline")) return NOT_FOUND;
        // При сбое каталога проверяем наличие конвейера без сборки предпросмотра.
        const input = catalog === null ? { ...request.data, builtin: undefined } : request.data;
        const found = selected(reader, input, catalog);
        if (found === null) return NOT_FOUND;
        return catalogMissing(found, catalog) ? CATALOG_UNAVAILABLE : { ok: true, value: found };
      });
    },
  };
}
