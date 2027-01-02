import { z } from "zod";

export const evidenceLevel = z.enum(["тест", "связка", "запуск", "окно"]);
export type EvidenceLevel = z.infer<typeof evidenceLevel>;

const text = z.string().trim().min(1);

export const liveRow = z.strictObject({
  id: z.string().regex(/^R[1-9][0-9]*$/u),
  state: z.enum(["pass", "fail", "unchecked"]),
  did: text.optional(),
  saw: text.optional(),
  shot: text.optional(),
  reason: text.optional(),
});

export type LiveRow = z.infer<typeof liveRow>;
export const liveRows = z.array(liveRow);

export const LIVE_STEP = -2;
export const LIVE_REPAIR_PREFIX = "note:live-check:";
export const MAX_LIVE_SHOT_BYTES = 512 * 1024;
export const MAX_LIVE_REQUEST_BYTES = 3 * 1024 * 1024;

export const liveFailureLabels: Readonly<Record<string, string>> = {
  program_unavailable: "Не удалось получить или проверить программу живой приёмки",
  copy_unavailable: "Не удалось создать копию проекта для живой приёмки",
  copy_head_changed: "В копии проекта нет ожидаемого коммита",
  browser_unavailable: "Chrome на машине проекта не найден",
  browser_start_failed: "Chrome найден, но не запустился",
  application_start_failed: "Приложение завершилось до готовности",
  start_failed: "Не удалось запустить приложение",
  not_ready: "Приложение не подтвердило готовность",
};

export const liveRequirement = z.strictObject({
  id: liveRow.shape.id,
  level: z.enum(["запуск", "окно"]),
});

export type LiveRequirement = z.infer<typeof liveRequirement>;
