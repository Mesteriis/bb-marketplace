import { z } from "zod";

export const findingState = z.enum(["open", "fixed", "withdrawn"]);
const shortText = (limit: number) => z.string().trim().min(1).max(limit);

export const reviewFindingInput = z.strictObject({
  place: shortText(240).describe("Путь и строка или точное место в результате"),
  problem: shortText(1500).describe("Что не работает"),
  need: shortText(1500).describe("Что нужно исправить"),
});

export const reviewAnswer = z.strictObject({
  no: z.int().positive(),
  state: findingState,
  note: z.string().trim().max(500).describe("Для fixed укажи, где исправлено, для withdrawn объясни, почему снято. Для open пояснение необязательно"),
  rule: z.unknown().optional().describe("При fixed и совпавшей причине: {ref: номер прежнего замечания, text: правило до 140 знаков, command?: прошедшая команда проверки}"),
});

export const outsideFinding = z.strictObject({
  title: shortText(160),
  place: shortText(240),
  why: shortText(500),
});
export const outsideFindings = z.array(outsideFinding).max(5);
export type OutsideFinding = z.output<typeof outsideFinding>;
export type ReviewFindingInput = z.output<typeof reviewFindingInput>;
export type ReviewAnswer = z.output<typeof reviewAnswer>;

export interface ReviewFinding extends ReviewFindingInput {
  readonly no: number;
  readonly round: number;
  readonly step: number;
  readonly state: z.output<typeof findingState>;
  readonly note: string | null;
}

export function reviewAnswerExample(no: number): string {
  return JSON.stringify({ answers: [{ no, state: "fixed", note: "Где исправлено" }] });
}

export function reviewAnswerProblems(open: readonly number[], answers: readonly ReviewAnswer[], passing: boolean) {
  const valid = new Set(open);
  const seen = new Map<number, ReviewAnswer>();
  const repeated = new Set<number>();
  for (const answer of answers) {
    if (seen.has(answer.no)) repeated.add(answer.no);
    seen.set(answer.no, answer);
  }
  return {
    missing: passing ? open.filter(no => !seen.has(no) || seen.get(no)?.state === "open") : [],
    foreign: [...seen.keys()].filter(no => !valid.has(no)),
    repeated: [...repeated],
    withoutReason: answers.filter(answer => answer.state !== "open" && answer.note.trim() === "").map(answer => answer.no),
  };
}
