import assert from "node:assert/strict";
import { test } from "node:test";

const thread = "thr_cleanup001";
const state = {
  trusted: true,
  currentThread: thread,
  targetThread: thread,
  expiresAt: 125_000,
  now: 100_000,
};

test("only a real click on the reviewed chat can collapse an open panel", async () => {
  const { confirmPanelCollapse } = await import("../lib/cleanup-view.ts");
  let open = true;
  let closes = 0;
  const panel = {
    getTabs: () => ({ open }),
    close: () => {
      open = false;
      closes += 1;
      return true;
    },
  };
  assert.equal(confirmPanelCollapse({ ...state, trusted: false }, panel), false);
  assert.equal(confirmPanelCollapse({ ...state, currentThread: "thr_another001" }, panel), false);
  assert.equal(confirmPanelCollapse({ ...state, now: 125_000 }, panel), false);
  assert.equal(confirmPanelCollapse(state, null), false);
  assert.equal(closes, 0);
  assert.equal(confirmPanelCollapse(state, panel), true);
  assert.equal(confirmPanelCollapse(state, panel), false);
  assert.equal(closes, 1);
});
