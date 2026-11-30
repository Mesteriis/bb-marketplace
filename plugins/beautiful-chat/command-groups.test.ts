import assert from "node:assert/strict";
import test from "node:test";
import { isRoutineGroup } from "./command-groups.ts";

test("only a command-only successful or running group may be folded", () => {
  const commands = ["thr_a:command:i41","thr_a:command:i42"];
  assert.equal(isRoutineGroup("Ran 2 commands",commands),true);
  assert.equal(isRoutineGroup("Running 2 commands",commands),true);
  assert.equal(isRoutineGroup("Ran 2 commands (1 error)",commands),false);
  assert.equal(isRoutineGroup("Ran 2 commands",[commands[0],"thr_a:approval:i42"]),false);
  assert.equal(isRoutineGroup("Ran 2 commands",[]),false);
  assert.equal(isRoutineGroup("Ran 2 commands",[commands[0]]),false);
  assert.equal(isRoutineGroup("Waiting for permission",commands),false);
});
