// T1576 T2: общее тело вердикта для операции, транспортов и схемы инструмента BB.
import { z } from "zod";

import { KEY_CHARS, PLAN_FLAG_LIMIT } from "../domain/pipeline-plan.ts";
import { outsideFindings, reviewAnswer, reviewFindingInput } from "../domain/review-finding.ts";
import { requirementProof } from "../domain/requirement-observation.ts";
import { resourceReports } from "../domain/role-observation.ts";
export { requirementProof, type RequirementProof } from "../domain/requirement-observation.ts";

const planAnswer = z.strictObject({
  flag: z.string().min(1).max(10 + 2 * KEY_CHARS),
  note: z.string().trim().min(1).max(500),
});

export const REVIEW_VERIFY_PAYLOAD = z.strictObject({
  result: z.enum(["pass", "fail"]),
  comment: z.string().max(4000).optional().describe("Замечание автору: что исправить"),
  proofs: z.array(requirementProof).optional().describe("Наблюдения по требованиям из поручения тестировщика"),
  resources: resourceReports.optional(),
  findings: z.array(reviewFindingInput).max(20).optional().describe("Новые замечания к работе при fail"),
  answers: z.array(reviewAnswer).optional().describe("Ответы по открытым номерам своего шага. При pass закрой каждый номер"),
  planAnswers: z.array(planAnswer).max(PLAN_FLAG_LIMIT).optional()
    .describe("Ответы по флагам плана: flag и краткое note. При pass по одному ответу на каждый показанный флаг"),
  outside: outsideFindings.optional().describe("Находки вне заявки: уйдут в бэклог и не меняют вердикт"),
});

export type ReviewVerifyPayload = z.output<typeof REVIEW_VERIFY_PAYLOAD>;
