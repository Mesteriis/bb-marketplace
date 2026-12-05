import { test } from "node:test";
import assert from "node:assert/strict";
import { leaseApplies } from "../src/ui/project/push-lease.ts";

test("a lease is offered only for the same-named branch of origin, with commits behind", () => {
  assert.equal(leaseApplies({branch: "main", upstream: "origin/main", behind: 1}), true);
  assert.equal(leaseApplies({branch: "feat/x", upstream: "origin/feat/x", behind: 2}), true);
});

test("none for an upstream that is another branch, another remote, or not behind", () => {
  // The push goes to origin's branch of the same name: a lease on any other ref would be refused.
  assert.equal(leaseApplies({branch: "feature", upstream: "origin/main", behind: 1}), false);
  assert.equal(leaseApplies({branch: "main", upstream: "fork/main", behind: 1}), false);
  assert.equal(leaseApplies({branch: "main", upstream: "origin/main/extra", behind: 1}), false);
  assert.equal(leaseApplies({branch: "main", upstream: "origin/main", behind: 0}), false);
  assert.equal(leaseApplies({branch: "main", upstream: "origin/main"}), false);
  assert.equal(leaseApplies({branch: "main", upstream: null, behind: 1}), false);
  assert.equal(leaseApplies({branch: null, upstream: "origin/main", behind: 1}), false);
});
