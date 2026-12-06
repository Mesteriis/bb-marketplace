import test from "node:test";
import assert from "node:assert/strict";
import { carryTimeouts, formatCommand, parseCommandLine, agentReport, argvProblem, confirmationLines, copyPathProblem, defaultSetup, ownerReport, sanitizeTail, setupConfig, setupLimits, setupIsEmpty,
  type SetupReport } from "../src/core/worktree-setup/model.ts";

test("setup is off by default, with nothing to copy or run, stopping on the first failure", () => {
  assert.deepEqual(defaultSetup, {enabled: false, copy: [], commands: [], onFailure: "stop"});
  assert.deepEqual(setupConfig.parse({}), defaultSetup);
  assert.equal(setupIsEmpty(defaultSetup), true);
});

test("copy paths are literal relative paths: no escape, no .git, no pattern, no control character", () => {
  assert.equal(copyPathProblem(".env"), null);
  assert.equal(copyPathProblem("config/local.json"), null);
  for (const bad of ["../x", "a/../b", "/etc/passwd", ".git/config", "a/.GIT/x", ".git", "", "a//b", "a/", "./a", "a/./b", "*.env", "a?b", "a[1]", "{a,b}", "a\\b", "a\nb", "a\rb", "a\0b", "~/x"]) {
    assert.notEqual(copyPathProblem(bad), null, JSON.stringify(bad));
  }
  assert.equal(copyPathProblem("x".repeat(setupLimits.pathLength + 1)), "PATH_TOO_LONG");
});

test("a command is an argv: a bare name or a relative path inside the worktree, plain arguments", () => {
  assert.equal(argvProblem(["npm", "ci"]), null);
  assert.equal(argvProblem(["./scripts/setup.sh", "--fast"]), null);
  assert.equal(argvProblem(["scripts/setup.sh"]), null);
  // Shell syntax is an ordinary argument, never interpreted.
  assert.equal(argvProblem(["echo", "a;b", "&&", "$(id)", "`id`", "|", ">"]), null);
  for (const bad of [[], [""], ["/bin/sh"], ["../x"], ["a/../x"], ["./"], ["a//b"], [".."], ["."], ["ls", ""], ["a\nb"], ["ls", "a\0b"], ["ls", "a\nb"], [".git/hooks/x"], ["a b"], ["~/x"]]) {
    assert.notEqual(argvProblem(bad), null, JSON.stringify(bad));
  }
  assert.equal(argvProblem(["ls", ...Array(setupLimits.args).fill("x")]), "TOO_MANY_ARGS");
});

test("the schema caps the lists, the timeout and refuses unknown keys", () => {
  assert.equal(setupConfig.safeParse({copy: Array(21).fill("a")}).success, false);
  assert.equal(setupConfig.safeParse({commands: Array(11).fill({argv: ["ls"]})}).success, false);
  assert.equal(setupConfig.safeParse({commands: [{argv: ["ls"], timeoutMs: 15 * 60_000 + 1}]}).success, false);
  assert.equal(setupConfig.safeParse({commands: [{argv: ["ls"], timeoutMs: 15 * 60_000}]}).success, true);
  assert.equal(setupConfig.safeParse({commands: [{argv: ["ls"], shell: true}]}).success, false);
  assert.equal(setupConfig.safeParse({run: "ls"}).success, false);
  assert.equal(setupConfig.safeParse({copy: ["../x"]}).success, false);
  assert.equal(setupConfig.safeParse({commands: [{argv: ["/bin/sh", "-c", "id"]}]}).success, false);
  assert.equal(setupConfig.safeParse({onFailure: "ignore"}).success, false);
});

test("the confirmation lists every path and every command as the owner wrote it, argument by argument", () => {
  const lines = confirmationLines({enabled: true, copy: [".env"], onFailure: "stop", commands: [{argv: ["npm", "ci"]}, {argv: ["echo", "a b", "c;d"], timeoutMs: 60_000}]});
  assert.deepEqual(lines, ["copy: .env", "run: npm ci", 'run: echo "a b" "c;d" (60 s)', "on failure: stop"]);
});

test("a tail loses control, escape and direction characters but keeps lines", () => {
  assert.equal(sanitizeTail("ok\n\u001b[31mred\u001b[0m\ttab\u0007\u202Eevil\u2066x\u0000"), "ok\nred\ttab??evil?x?");
});

const report: SetupReport = {
  state: "failed",
  copy: [{path: ".env", status: "copied", bytes: 12}, {path: "a/b", status: "rejected", code: "NOT_REGULAR"}],
  commands: [{index: 0, name: "npm", status: "failed", exitCode: 1, durationMs: 5, tail: "token=SECRET-VALUE", truncated: false},
    {index: 1, name: "x", status: "skipped", exitCode: null, durationMs: 0, tail: "", truncated: false}],
};

test("the agent's view has statuses and exit codes and never an output tail", () => {
  const view = agentReport(report);
  assert.equal(JSON.stringify(view).includes("SECRET-VALUE"), false);
  assert.equal("tail" in view.commands[0]!, false);
  assert.deepEqual(view, {state: "failed", copy: report.copy, commands: [
    {index: 0, name: "npm", status: "failed", exitCode: 1, durationMs: 5}, {index: 1, name: "x", status: "skipped", exitCode: null, durationMs: 0}]});
});

test("the owner's view keeps a sanitized, capped tail", () => {
  const view = ownerReport({...report, commands: [{...report.commands[0]!, tail: "a\u202Eb\n" + "z".repeat(300_000)}]});
  assert.equal(view.commands[0]!.tail.includes("\u202E"), false);
  assert.ok(view.commands[0]!.tail.length <= setupLimits.tailBytes);
});

test("a command line is split into arguments by spaces and double quotes only; nothing is substituted", () => {
  assert.deepEqual(parseCommandLine("npm ci --ignore-scripts"), ["npm", "ci", "--ignore-scripts"]);
  assert.deepEqual(parseCommandLine('  echo "a b"   c  '), ["echo", "a b", "c"]);
  assert.deepEqual(parseCommandLine('echo "say \\"hi\\" \\\\ now"'), ["echo", 'say "hi" \\ now']);
  assert.deepEqual(parseCommandLine("echo $(id) `id` a;b && c | d > e *.txt ~ $HOME 'x y'"), ["echo", "$(id)", "`id`", "a;b", "&&", "c", "|", "d", ">", "e", "*.txt", "~", "$HOME", "'x", "y'"]);
  assert.deepEqual(parseCommandLine('echo ""'), ["echo", ""]);
  assert.equal(parseCommandLine('echo "open'), null);
  assert.deepEqual(parseCommandLine(""), []);
});

test("a formatted command line parses back to the same argv", () => {
  for (const argv of [["npm", "ci"], ["echo", "a b", 'q"uote', "back\\slash", "$(x)", "a;b"], ["./scripts/setup.sh", "--name=x y"]]) {
    assert.deepEqual(parseCommandLine(formatCommand(argv)), argv);
  }
});

test("the confirmation shows direction and format characters as code points, in an argument and in a path", () => {
  const lines = confirmationLines({enabled: true, copy: ["a‮b.env"], onFailure: "stop", commands: [{argv: ["echo", "x​y⁦z", "ok"]}]});
  assert.deepEqual(lines, ["copy: aU+202Eb.env", "run: echo \"xU+200ByU+2066z\" ok", "on failure: stop"]);
  assert.equal(lines.join("").includes("‮"), false);
});

test("a timeout stays with the identical command, not with the line number", () => {
  const before = [{argv: ["a"], timeoutMs: 1000}, {argv: ["b"], timeoutMs: 2000}, {argv: ["c"]}];
  // The first line deleted: b keeps 2000 and c keeps none.
  assert.deepEqual(carryTimeouts(before, [["b"], ["c"]]), [{argv: ["b"], timeoutMs: 2000}, {argv: ["c"]}]);
  // A line inserted at the top: nobody inherits its neighbour's timeout.
  assert.deepEqual(carryTimeouts(before, [["new"], ["a"], ["b"]]), [{argv: ["new"]}, {argv: ["a"], timeoutMs: 1000}, {argv: ["b"], timeoutMs: 2000}]);
  // An edited command is a new command.
  assert.deepEqual(carryTimeouts(before, [["a", "--x"]]), [{argv: ["a", "--x"]}]);
});
