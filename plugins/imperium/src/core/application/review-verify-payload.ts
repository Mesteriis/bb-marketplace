// T1576 T2: общее тело вердикта для операции, транспортов и схемы инструмента BB.
import { z } from "zod";

import { requirementProof } from "../domain/requirement-observation.ts";
import { resourceReports } from "../domain/role-observation.ts";
export { requirementProof, type RequirementProof } from "../domain/requirement-observation.ts";

export const REVIEW_VERIFY_PAYLOAD = z.strictObject({
  result: z.enum(["pass", "fail"]),
  comment: z.string().max(4000).optional().describe("Замечание автору: что исправить"),
  proofs: z.array(requirementProof).optional().describe("Наблюдения по требованиям из поручения тестировщика"),
  resources: resourceReports.optional(),
});

export type ReviewVerifyPayload = z.output<typeof REVIEW_VERIFY_PAYLOAD>;
