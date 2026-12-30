// P5-03: раздельные номера ревизий и сборка разницы плана — проверки (4) и (7).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import { nextRevision, planDiff } from "./plan-revision.ts";

let kit: Kit;

beforeEach(() => {
  kit = createOpsKit();
});
afterEach(() => kit.close());

const contract = (id: string, revNo: number, campaign = "c1") => kit.st.port.run(
  "INSERT INTO product_contract_revision (id, campaign_id, rev_no, status, created_at, updated_at, created_by) VALUES (?, ?, ?, 'superseded', 1, 1, 'seed')",
  [id, campaign, revNo]);
const plan = (id: string, revNo: number) => kit.st.port.run(
  "INSERT INTO plan_revision (id, campaign_id, rev_no, created_at, updated_at, created_by) VALUES (?, 'c1', ?, 1, 1, 'seed')", [id, revNo]);
const next = (table: "product_contract_revision" | "plan_revision") => nextRevision(kit.st.port, table, "c1");

describe("номера ревизий", () => {
  it("первый — 1, предыдущей нет; дальше наибольший + 1 и предыдущая на единицу меньше", () => {
    expect(next("product_contract_revision")).toEqual({ revNo: 1, previousId: null });
    contract("r2", 2);
    contract("r1", 1);
    contract("x5", 5, "c2");
    expect(next("product_contract_revision")).toEqual({ revNo: 3, previousId: "r2" });
    expect(next("plan_revision")).toEqual({ revNo: 1, previousId: null });
  });

  it.each<[string, number[]]>([["пропущен второй", [1, 3]], ["нет первого", [2]], ["нулевой номер", [0, 1]]])(
    "(7) %s — истории нет", (_name, numbers) => {
      for (const n of numbers) plan(`p${n}`, n);
      expect(next("plan_revision")).toBeUndefined();
    });
});

describe("(4) разница плана", () => {
  it("исходный план: всё действующее — added, снятых нет", () => {
    expect(planDiff(null, "r1", [], ["q2", "q1"])).toEqual({ from: null, to: "r1", added: ["q1", "q2"], withdrawn: [] });
    expect(planDiff(null, "r1", [], [])).toEqual({ from: null, to: "r1", added: [], withdrawn: [] });
  });

  it("вторая ревизия: q1 отозвано, q2 добавлено", () => {
    expect(planDiff("r1", "r2", ["q1"], ["q2"])).toEqual({ from: "r1", to: "r2", added: ["q2"], withdrawn: ["q1"] });
  });

  it("оставшееся не попадает никуда; списки по возрастанию", () => {
    expect(planDiff("r1", "r2", ["q9", "q3", "q5"], ["q5", "q7", "q2"]))
      .toEqual({ from: "r1", to: "r2", added: ["q2", "q7"], withdrawn: ["q3", "q9"] });
  });
});
