// К6 (T1575), стык 12: публикация недостающих профилей версии заявки. Только связывание: пары читает оркестрация,
// публикует приложение — друг друга эти модули не видят.
import { publishProfilesForRun } from "../core/application/ops/pipeline-profiles.ts";
import type { ModelCatalog } from "../core/ports/roster.ts";
import type { OperationContext } from "../core/application/registry.ts";
import { readProfilePairs, readSpecialistModels } from "../core/orchestration/pipeline/resume-roles.ts";
import { readLiveProfilePair } from "../core/orchestration/pipeline/roles.ts";
import { modelCatalog, rosterDeps } from "./roster.ts";

/**
 * Для «Отдать в работу» и «Продолжить»: зовётся после `startRun` в единице работы команды. `null` — профили есть; иначе
 * пара для отказа `profile_unavailable` (роль, модель). Каталог моделей читает транспорт этих команд.
 */
export const publishRunProfiles = (bootId: string, catalog: () => ModelCatalog | undefined = modelCatalog.cell) => (ctx: OperationContext, campaignId: string, resume = false) =>
  publishProfilesForRun(ctx, { ...rosterDeps(bootId), catalog }, readProfilePairs(ctx.tx, campaignId, resume),
    readSpecialistModels(ctx.tx, campaignId), readLiveProfilePair(ctx.tx, campaignId));
