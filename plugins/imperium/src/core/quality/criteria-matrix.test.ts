// P7-05, заход 3: перебор по ОБЩЕМУ правилу «не доказано, пока не доказано».
// Правило (литерал): доказательство применимо, только когда ВСЕ нужные потребителю факты присутствуют и совпали,
// а состояние записи допустимо потребителю. Ожидание выводится из этого правила, а не из реализации.
import { describe, expect, it } from "vitest";
import { reaffirmedEvidenceInput, validEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import { checkApplicabilityForRelease, reassess } from "./applicability.ts";
import { blockerSatisfied, criterionVerdict, evidenceComplete, missingEvidence, type TaskEvidenceView } from "./criteria.ts";
import type { EvidenceRecord } from "./evidence.ts";

type Consumer = "criterion" | "blocker" | "release";
type Variant = "match" | "mismatch" | "missing" | "empty";
type State = "plain" | "simulated" | "reaffirmed_ok" | "reaffirmed_no_decision" | "simulated_missing";

interface FactSpec {
  readonly name: string;
  readonly consumers: readonly Consumer[];
}
const ALL: readonly Consumer[] = ["criterion", "blocker", "release"];
const FACTS: readonly FactSpec[] = [
  { name: "cover_id", consumers: ["criterion"] },
  { name: "cover_version", consumers: ["criterion"] },
  { name: "cover_text", consumers: ["criterion"] },
  { name: "record_task", consumers: ALL },
  { name: "view_task", consumers: ALL },
  { name: "view_candidate", consumers: ALL },
  { name: "assess_candidate", consumers: ALL },
  { name: "assess_base", consumers: ALL },
  { name: "assess_contract", consumers: ALL },
  { name: "assess_env", consumers: ALL },
  { name: "assess_test", consumers: ALL },
];
const VARIANTS: readonly Variant[] = ["match", "mismatch", "missing", "empty"];
const STATES: readonly State[] = ["plain", "simulated", "reaffirmed_ok", "reaffirmed_no_decision", "simulated_missing"];

const pick = (variant: Variant, v: string | number): string | number | undefined => {
  if (variant === "match") return v;
  if (variant === "missing") return undefined;
  if (variant === "empty") return typeof v === "number" ? 0 : "";
  return typeof v === "number" ? v + 1 : `${v}-x`;
};

const rawFor = (state: State): Record<string, unknown> => {
  const raw = state.startsWith("reaffirmed") ? reaffirmedEvidenceInput() : validEvidenceInput();
  if (state === "simulated") raw.simulated = true;
  if (state === "simulated_missing") delete raw.simulated;
  if (state === "reaffirmed_no_decision") delete raw.reaffirmation;
  return raw;
};

interface Built {
  readonly record: EvidenceRecord;
  readonly view: TaskEvidenceView;
  readonly criterion: TaskEvidenceView["criteria"][number];
  readonly release: { candidate_sha: string; task_ids: string[] };
}

const build = (state: State, fact: string, variant: Variant, mandatory: boolean): Built => {
  const baseSha = state === "reaffirmed_ok" ? "def5678" : "abc1234";
  const v = (name: string, value: string | number) => (name === fact ? pick(variant, value) : value);
  const raw = rawFor(state);
  raw.task_id = v("record_task", "task-1");
  const facts = {
    base_sha: v("assess_base", baseSha), candidate_sha: v("assess_candidate", "cand-1"), changed_paths: [],
    contract_rev_id: v("assess_contract", "contract-rev-7"), env_fingerprint: v("assess_env", "bb-1.2.3"), test_version: v("assess_test", "test-v5"),
  };
  const record = reassess(raw as unknown as EvidenceRecord, facts as never);
  const criterion = { id: "c1", task_id: "task-1", text: "Работает", version: 1, mandatory, changed_by: null };
  const cover = { criterion_id: v("cover_id", "c1"), criterion_version: v("cover_version", 1), criterion_text: v("cover_text", "Работает") };
  const task_id = v("view_task", "task-1") as string;
  const candidate_sha = v("view_candidate", "cand-1") as string;
  return {
    record, criterion, release: { candidate_sha, task_ids: [task_id] },
    view: { task_id, candidate_sha, criteria: [criterion], evidence: [{ record, covers: [cover as never] }] },
  };
};

const statesAllowed: Record<Consumer, readonly State[]> = {
  criterion: ["plain"],
  blocker: ["plain", "reaffirmed_ok"],
  release: ["plain", "simulated", "reaffirmed_ok"],
};
const factsMatch = (consumer: Consumer, fact: string, variant: Variant): boolean => {
  const spec = FACTS.find((f) => f.name === fact) as FactSpec;
  return !spec.consumers.includes(consumer) || variant === "match";
};
const expected = (consumer: Consumer, state: State, fact: string, variant: Variant): boolean =>
  factsMatch(consumer, fact, variant) && statesAllowed[consumer].includes(state);

let combos = 0;
let checks = 0;

describe("перебор: каждый факт × {совпал, не совпал, отсутствует, пустой} × {обязательный, необязательный} × состояния", () => {
  for (const state of STATES) {
    for (const fact of FACTS) {
      for (const variant of VARIANTS) {
        for (const mandatory of [true, false]) {
          it(`${state} / ${fact.name}=${variant} / mandatory=${mandatory}`, () => {
            const b = build(state, fact.name, variant, mandatory);
            const crit = expected("criterion", state, fact.name, variant);
            expect(criterionVerdict(b.view, b.criterion).applicable).toBe(crit);
            expect(missingEvidence(b.view).includes("c1")).toBe(mandatory && !crit);
            expect(evidenceComplete(b.view)).toBe(mandatory && crit);
            expect(blockerSatisfied("blocks", b.view.task_id, b.view.candidate_sha, [b.record]) === "resolved").toBe(expected("blocker", state, fact.name, variant));
            expect(checkApplicabilityForRelease([b.record], b.release).ok).toBe(expected("release", state, fact.name, variant));
            combos += 1;
            checks += 5;
          });
        }
      }
    }
  }

  it("контроль: полностью совпавшие факты для обычного живого запуска — применимо всеми потребителями", () => {
    const b = build("plain", "none", "match", true);
    expect(evidenceComplete(b.view)).toBe(true);
    expect(blockerSatisfied("blocks", "task-1", "cand-1", [b.record])).toBe("resolved");
    expect(checkApplicabilityForRelease([b.record], b.release).ok).toBe(true);
  });

  it("итог: число комбинаций", () => {
    expect(combos).toBe(5 * 11 * 4 * 2);
    expect(combos).toBe(440);
    expect(checks).toBe(2200);
  });
});
