import { test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads, type GitAction } from "../src/core/git.ts";
import { agentAllows } from "../src/core/agent-policy.ts";

const kinds = gitAction.options.map(option => option.shape.kind.value as GitAction["kind"]);
// What an agent may run beyond reads, written out: a new kind is refused until someone adds it here on purpose.
const agentWrites = ["hunk", "stage", "commit"];

test("an agent runs every read with read permission and no write", () => {
  for (const kind of kinds.filter(kind => reads.has(kind))) {
    assert.equal(agentAllows({kind} as GitAction, "read"), true, kind);
    assert.equal(agentAllows({kind} as GitAction, "write"), true, kind);
    assert.equal(agentAllows({kind} as GitAction, "none"), false, kind);
  }
});

test("an agent is refused every write except stage, hunk and its own commit", () => {
  for (const kind of kinds.filter(kind => !reads.has(kind))) {
    for (const permission of ["none", "read", "write"] as const) {
      assert.equal(agentAllows({kind} as GitAction, permission), permission === "write" && agentWrites.includes(kind), kind + " with " + permission);
    }
  }
});

test("the new local actions are refused to an agent, even with write permission", () => {
  const owners = ["stashSave", "stashApply", "stashPop", "stashDrop", "cherryPick", "revert", "branchRename", "branchDelete", "branchCleanupDelete"];
  for (const kind of owners) assert.equal(agentAllows({kind} as GitAction, "write"), false, kind);
  for (const kind of ["stashList", "stashShow", "branchCleanup"]) assert.equal(agentAllows({kind} as GitAction, "read"), true, kind);
});

test("reset in every mode and the reflog undo are the owner's; the reflog and the reset preview are readable", () => {
  for (const mode of ["soft", "mixed", "hard", "keep"]) {
    for (const permission of ["none", "read", "write"] as const) {
      assert.equal(agentAllows({ kind: "reset", mode } as GitAction, permission), false, "reset " + mode + " with " + permission);
      assert.equal(agentAllows({ kind: "resetPreview", mode } as GitAction, permission), permission !== "none", "resetPreview " + mode + " with " + permission);
    }
  }
  for (const permission of ["none", "read", "write"] as const) {
    assert.equal(agentAllows({ kind: "reflogUndo" } as GitAction, permission), false, "reflogUndo with " + permission);
    assert.equal(agentAllows({ kind: "reflog" } as GitAction, permission), permission !== "none", "reflog with " + permission);
  }
  // The older undo of a finished merge or rebase stays the owner's too.
  assert.equal(agentAllows({ kind: "undo" } as GitAction, "write"), false);
});

test("an agent may ask to open a pull request as a draft, never with reviewers", async () => {
  const { agentPullAllows } = await import("../src/core/agent-policy.ts");
  const create = { kind: "create" as const, head: "topic", base: "main", expected: "a".repeat(40), title: "T", body: "" };
  assert.equal(agentPullAllows(create), true);
  assert.equal(agentPullAllows({ ...create, draft: true }), true);
  assert.equal(agentPullAllows({ ...create, reviewers: [] }), true);
  assert.equal(agentPullAllows({ ...create, reviewers: ["ann"] }), false);
  assert.equal(agentPullAllows({ ...create, draft: true, reviewers: ["ann"] }), false);
});

test("an agent may use every watch action with read or write permission and none without it", async () => {
  const { agentWatchAllows } = await import("../src/core/agent-policy.ts");
  const { watchRequestSchema } = await import("../src/core/pr-watch.ts");
  // Every action the tool accepts, written out: a new one is refused until someone adds it here on purpose.
  const accepted = ["start", "stop", "list"];
  assert.deepEqual([...watchRequestSchema.shape.action.options], accepted);
  for (const action of accepted as ("start" | "stop" | "list")[]) {
    assert.equal(agentWatchAllows(action, "none"), false, action);
    assert.equal(agentWatchAllows(action, "read"), true, action);
    assert.equal(agentWatchAllows(action, "write"), true, action);
  }
  assert.equal(agentWatchAllows("merge" as never, "write"), false);
});

test("an agent may read a file's history and blame with read or write permission, never without; neither writes", () => {
  for (const kind of ["fileHistory", "fileBlame"]) {
    assert.equal(reads.has(kind as GitAction["kind"]), true, kind);
    for (const permission of ["none", "read", "write"] as const) {
      assert.equal(agentAllows({kind} as GitAction, permission), permission !== "none", kind + " with " + permission);
    }
  }
});

test("the file reads take a plain path and HEAD or a full hash, nothing else", () => {
  const hash = "a".repeat(40);
  assert.equal(gitAction.safeParse({kind: "fileHistory", path: "dir/a b.txt"}).success, true);
  assert.equal(gitAction.safeParse({kind: "fileHistory", path: "a.txt", revision: hash, offset: 10_000, limit: 100}).success, true);
  assert.equal(gitAction.safeParse({kind: "fileBlame", path: "a.txt", revision: "HEAD"}).success, true);
  for (const bad of [{path: "../a"}, {path: "/a"}, {path: "a\nb"}, {path: "a.txt", revision: "main"}, {path: "a.txt", revision: "--all"},
    {path: "a.txt", limit: 101}, {path: "a.txt", offset: 10_001}, {path: "a.txt", limit: 0}]) {
    assert.equal(gitAction.safeParse({kind: "fileHistory", ...bad}).success, false, JSON.stringify(bad));
  }
  assert.equal(gitAction.safeParse({kind: "fileBlame", path: ".git/config"}).success, false);
});

test("no git action reaches the background server check: it is no action kind, and an agent is refused it with every permission", () => {
  assert.equal(kinds.includes("serverCheck" as never), false);
  for (const permission of ["none", "read", "write"] as const) assert.equal(agentAllows({kind: "serverCheck"} as unknown as GitAction, permission), false, permission);
});
