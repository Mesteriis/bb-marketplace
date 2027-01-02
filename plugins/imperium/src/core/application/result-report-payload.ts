// Одно тело отчёта для команды, транспортов и схемы инструмента BB.
import { z } from "zod";
import { liveRows } from "../domain/live.ts";
import { outsideFindings } from "../domain/review-finding.ts";
import { EVIDENCE_RESULTS } from "../domain/index.ts";
import { resourceReports } from "../domain/role-observation.ts";

const nonEmpty = z.string().refine((value) => value.trim() !== "");
const Diagnosis = z.strictObject({
  reproduced: z.boolean().optional(), cause: nonEmpty.optional(), fix: nonEmpty.optional(), regression: nonEmpty.optional(),
  performance: z.strictObject({
    conditions: nonEmpty.optional(), unit: nonEmpty.optional(), before: z.number().nonnegative().optional(), after: z.number().nonnegative().optional(),
  }).optional(),
});
export const ReportPayload = z.object({
  result: z.enum(EVIDENCE_RESULTS), summary: nonEmpty.optional(), command: nonEmpty.optional(), diagnosis: Diagnosis.optional().describe("Диагностика последнего захода специалиста"),
  resources: resourceReports.optional(),
  live: liveRows.optional().describe("Живая приёмка: строки по всем требованиям запуска и окна"),
  outside: outsideFindings.optional().describe("Находки вне заявки: уйдут в бэклог проекта"),
  architectureReason: z.string().trim().min(1).max(1200).optional().describe("Почему необходима новая связь между блоками схемы"),
  // BB не принимает рекурсивную схему инструмента: объявляем любое значение, а JSON проверяет вторая ступень.
  proposal: z.unknown().pipe(z.json()).optional().describe("Разница требований и плана для служебного задания на разбор изменения"),
}).strict();
