import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accountHosts, backgroundRemote, failurePause, forgeHosts, isDue, MAX_PAUSE_MS, serverCheckSettings, serverNews, serverText, skippedLines, statusLine, type CheckMemo,
} from "../src/core/server-check.ts";
import { mainSettings } from "../src/core/settings/main.ts";

const memo = (over: Partial<CheckMemo> = {}): CheckMemo => ({branch: "main", failures: 0, nextAt: 0, lastOkAt: null, ...over});
const MIN = 60_000;
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);

test("the server check is off by default and takes 5 to 240 whole minutes", () => {
  assert.deepEqual(serverCheckSettings.parse({}), {enabled: false, minutes: 15});
  for (const minutes of [5, 15, 240]) assert.equal(serverCheckSettings.safeParse({minutes}).success, true, String(minutes));
  for (const minutes of [0, 4, 241, 15.5, -1, "15"]) assert.equal(serverCheckSettings.safeParse({minutes}).success, false, String(minutes));
});

test("the plugin's settings section accepts the two server check settings and refuses bad values", () => {
  assert.equal(mainSettings.safeParse({serverCheckEnabled: true, serverCheckMinutes: 30}).success, true);
  assert.equal(mainSettings.safeParse({serverCheckMinutes: 4}).success, false);
  assert.equal(mainSettings.safeParse({serverCheckEnabled: "yes"}).success, false);
  assert.equal(mainSettings.safeParse({autoFetchEnabled: true}).success, false);
});

test("a notice only when the server's commit differs from the copy's own and is not the one already announced, after the baseline", () => {
  const look = (serverSha: string | null, localSha: string | null = A, branch: string | null = "main") => ({branch, localSha, serverSha});
  // first look of a run: baseline only, but what differs is remembered
  assert.deepEqual(serverNews(undefined, false, look(B)), {notify: false, announced: {branch: "main", sha: B}});
  assert.deepEqual(serverNews(memo({announced: {branch: "main", sha: B}}), false, look(B)), {notify: false, announced: {branch: "main", sha: B}});
  // the server moved after the baseline
  assert.deepEqual(serverNews(memo(), true, look(B)), {notify: true, announced: {branch: "main", sha: B}});
  assert.deepEqual(serverNews(memo({announced: {branch: "main", sha: B}}), true, look(C)), {notify: true, announced: {branch: "main", sha: C}});
  // the same server commit is not announced twice
  assert.equal(serverNews(memo({announced: {branch: "main", sha: B}}), true, look(B)).notify, false);
  // equal: silence, memory cleared; a later change speaks again
  assert.deepEqual(serverNews(memo({announced: {branch: "main", sha: B}}), true, look(A)), {notify: false, announced: null});
  assert.equal(serverNews(memo(), true, look(B)).notify, true);
  // unknowns are silent and keep the memory: detached HEAD, no remote-tracking branch, no such branch on the server
  const kept = memo({announced: {branch: "main", sha: B}});
  for (const unknown of [look(B, A, null), look(B, null), look(null)]) assert.deepEqual(serverNews(kept, true, unknown), {notify: false, announced: kept.announced});
  // another branch with the same server commit is another notice
  assert.equal(serverNews(memo({announced: {branch: "old", sha: B}}), true, look(B)).notify, true);
});

test("the notice names the project and branch with controls and direction marks shown as code points, in both languages", () => {
  const text = serverText("api\u202Egnp.exe\n", "feat/\u2066x\u2069\u0000y", "en");
  assert.equal(text.title, "Makosh Git");
  assert.equal(text.body, "apiU+202Egnp.exeU+000A: the server has new commits for branch feat/U+2066xU+2069U+0000y");
  assert.equal(serverText("web", "main", "ru").body, "web: на сервере есть новые коммиты для ветки main");
  assert.ok(serverText("p".repeat(500), "b".repeat(500), "en").body.length < 260);
  assert.equal(/[\u202A-\u202E\u2066-\u2069\u061C\u200E\u200F\u0000-\u001f]/.test(serverText("a\u202Eb\u200Fc", "x\u061Cy", "ru").body), false);
});

test("a failing copy waits longer each time, never forever, and is due again when its pause ends", () => {
  const interval = 15 * MIN;
  assert.deepEqual([1, 2, 3, 4, 5].map(failures => failurePause(failures, interval)), [30 * MIN, 60 * MIN, 120 * MIN, 240 * MIN, 360 * MIN]);
  assert.equal(failurePause(50, interval), MAX_PAUSE_MS);
  assert.equal(isDue(undefined, 1_000), true);
  assert.equal(isDue(memo({nextAt: 5_000}), 4_999), false);
  assert.equal(isDue(memo({nextAt: 5_000}), 5_000), true);
});

test("the status line says when the last server check was and how many copies failed", () => {
  assert.equal(statusLine(null, "en", 0), "No server check yet.");
  assert.equal(statusLine({lastAt: 0, errors: 2, checked: 4}, "en", 3 * MIN), "Last server check: 3 min, errors: 2");
  assert.equal(statusLine({lastAt: 0, errors: 0, checked: 4}, "ru", 3 * MIN), "Последняя проверка сервера: 3 мин, ошибки: 0");
  assert.equal(statusLine(null, "ru", 0), "Проверка сервера ещё не выполнялась.");
});

test("the server check asks only https and ssh addresses of a host an account is for", () => {
  const accounts = [{kind: "github", origin: "https://api.github.com", username: "me"}, {kind: "gitlab", origin: "https://git.example.org", username: "u2"}, {kind: "azure", origin: "https://dev.azure.com", username: "u3"}];
  const hosts = forgeHosts(accounts);
  assert.deepEqual(hosts.sort(), ["dev.azure.com", "git.example.org", "github.com", "ssh.dev.azure.com", "vs-ssh.visualstudio.com"]);
  assert.deepEqual(accountHosts(accounts), [{host: "github.com", username: "me"}, {host: "git.example.org", username: "u2"}, {host: "dev.azure.com", username: "u3"}]);
  assert.deepEqual(backgroundRemote("https://github.com/o/r.git", hosts), {transport: "https", host: "github.com"});
  assert.deepEqual(backgroundRemote("git@github.com:o/r.git", hosts), {transport: "ssh", host: "github.com"});
  assert.deepEqual(backgroundRemote("git@ssh.dev.azure.com:v3/org/p/r", hosts), {transport: "ssh", host: "ssh.dev.azure.com"});
  for (const bad of ["https://other.example/o/r", "git@evil.example:o/r", "https://github.com\\@evil.example/o/r", "ext::/abs/script", "fd::3", "/abs/path", "file:///abs/path",
    "../relative", "https://user:pw@github.com/o/r", "https://github.com/o r", "git@github.com:o/r\n", "github-work:o/r"]) assert.equal(backgroundRemote(bad, hosts), null, JSON.stringify(bad));
  assert.equal(backgroundRemote("https://github.com/o/r", []), null);
});

test("the skipped copies are listed with a reason in words and a name cleaned of control and direction characters", () => {
  const lines = skippedLines([{copyId: "a", name: "app", code: "UNSUITABLE_REMOTE"}, {copyId: "b", name: "we\u202Eb\n", code: "NO_ORIGIN"}, {copyId: "c", name: "x", code: "SOMETHING"}], "en");
  assert.deepEqual(lines, ["app — its origin is not an https or ssh address of a server you have an account for", "weU+202EbU+000A — it has no usable origin", "x — not suitable"]);
  assert.equal(skippedLines([{copyId: "a", name: "app", code: "OUTSIDE_PROJECTS"}], "ru")[0], "app — она вне папки проектов");
});

import { failureFor } from "../src/core/workspace.ts";
import { unsuitableCodes } from "../src/core/server-check.ts";

test("every reason code the host can give reaches the service as itself, not as an unknown failure", () => {
  for (const code of unsuitableCodes) assert.equal(failureFor(new Error(code), "GIT_RESULT_UNKNOWN").code, code, code);
});
