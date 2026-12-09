// Small slice 16: an account card tells who decided a transfer — the ZenMoney sync's confirmation apart from the owner's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionText } from "../../src/ui/accounts/model.ts";

test("решённый перевод: автоматически по операции ZenMoney, владельцем, вручную, отклонён", () => {
  const row = { from: { account: "a", id: "1" }, to: { account: "b", id: "2" }, at: "2026-12-09T10:00:00.000Z" };
  assert.equal(decisionText({ ...row, state: "confirmed", manual: false, automatic: true }), "Подтверждён автоматически по операции ZenMoney");
  assert.equal(decisionText({ ...row, state: "confirmed", manual: false }), "Подтверждён владельцем");
  assert.equal(decisionText({ ...row, state: "confirmed", manual: true }), "Связан владельцем вручную");
  assert.equal(decisionText({ ...row, state: "rejected", manual: false }), "Отклонён владельцем");
});
