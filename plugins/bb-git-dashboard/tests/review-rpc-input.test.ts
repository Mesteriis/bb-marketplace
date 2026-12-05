import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewHandlers } from "../src/adapters/bb/review-rpc.ts";

test("a pull request action is parsed at the RPC boundary: a string is not a flag", async () => {
  let credentials = 0;
  const handlers = reviewHandlers({log: {warn() {}}} as never, {credential: async () => { credentials++; throw new Error("ACCOUNT_UNCONFIGURED"); }, mirror: {} as never});
  const caller = {experimental_caller: {kind: "client"}};
  const target = {accountId: "a", repo: "o/r", number: 7};
  for (const action of [{kind: "merge", method: "merge", deleteBranch: "false"}, {kind: "merge", method: "merge", when: "later"}, {kind: "updateBranch", style: "squash"}, {kind: "nope"}]) {
    const answer = await handlers.prPrepare({...target, action} as never, caller as never);
    assert.equal(answer.ok, false);
    assert.equal((answer as {code: string}).code, "INVALID_INPUT", JSON.stringify(action));
  }
  assert.equal(credentials, 0);
  // A valid action goes on to the account.
  const valid = await handlers.prPrepare({...target, action: {kind: "merge", method: "merge", deleteBranch: false}} as never, caller as never);
  assert.equal((valid as {code: string}).code, "ACCOUNT_UNCONFIGURED");
});
