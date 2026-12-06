import assert from "node:assert/strict";
import { test } from "node:test";
import { autoFetchSettings, behindNotice, behindText, failurePause, isDue, MAX_PAUSE_MS, statusLine, type FetchMemo } from "../src/core/fetch-watch.ts";
import { mainSettings } from "../src/core/settings/main.ts";

const memo = (over: Partial<FetchMemo> = {}): FetchMemo => ({branch: "main", behind: 0, failures: 0, nextAt: 0, lastOkAt: null, ...over});
const MIN = 60_000;

test("auto-fetch is off by default and takes 5 to 240 whole minutes", () => {
  assert.deepEqual(autoFetchSettings.parse({}), {enabled: false, minutes: 15});
  for (const minutes of [5, 15, 240]) assert.equal(autoFetchSettings.safeParse({minutes}).success, true, String(minutes));
  for (const minutes of [0, 4, 241, 15.5, -1, "15"]) assert.equal(autoFetchSettings.safeParse({minutes}).success, false, String(minutes));
});

test("the plugin's settings section accepts the two auto-fetch settings and refuses bad values", () => {
  assert.equal(mainSettings.safeParse({autoFetchEnabled: true, autoFetchMinutes: 30}).success, true);
  assert.equal(mainSettings.safeParse({autoFetchMinutes: 4}).success, false);
  assert.equal(mainSettings.safeParse({autoFetchEnabled: "yes"}).success, false);
});

test("a notice only when behind grew on the same branch, after the baseline", () => {
  const seen = (behind: number, branch: string | null = "main", upstream: string | null = "origin/main") => ({branch, upstream, behind});
  // first cycle of this run: baseline only, whatever the number
  assert.equal(behindNotice(undefined, false, seen(3)), false);
  assert.equal(behindNotice(memo({behind: 0}), false, seen(3)), false);
  // grew
  assert.equal(behindNotice(memo({behind: 0}), true, seen(1)), true);
  assert.equal(behindNotice(memo({behind: 2}), true, seen(3)), true);
  // not grown: silence, also when it is still behind
  assert.equal(behindNotice(memo({behind: 3}), true, seen(3)), false);
  assert.equal(behindNotice(memo({behind: 3}), true, seen(2)), false);
  assert.equal(behindNotice(memo({behind: 3}), true, seen(0)), false);
  // reset and then grown again notifies again
  assert.equal(behindNotice(memo({behind: 0}), true, seen(1)), true);
  // another branch than last time: a new baseline
  assert.equal(behindNotice(memo({branch: "old", behind: 0}), true, seen(5)), false);
  // detached HEAD, no upstream, no copy memory
  assert.equal(behindNotice(memo(), true, seen(4, null)), false);
  assert.equal(behindNotice(memo(), true, seen(4, "main", null)), false);
  assert.equal(behindNotice(undefined, true, seen(4)), false);
});

test("the notice names the project and branch with controls and direction marks shown as code points, in both languages", () => {
  const text = behindText("api\u202Egnp.exe\n", "feat/\u2066x\u2069\u0000y", 3, "en");
  assert.equal(text.title, "Makosh Git");
  assert.equal(text.body, "apiU+202Egnp.exeU+000A: branch feat/U+2066xU+2069U+0000y is 3 behind its upstream");
  assert.equal(behindText("web", "main", 2, "ru").body, "web: ветка main отстала от upstream на 2");
  const long = behindText("p".repeat(500), "b".repeat(500), 1, "en").body;
  assert.ok(long.length < 260, String(long.length));
  assert.equal(/[\u202A-\u202E\u2066-\u2069\u061C\u200E\u200F\u0000-\u001f]/.test(behindText("a\u202Eb\u200Fc", "x\u061Cy", 1, "ru").body), false);
});

test("a failing copy waits longer each time, never forever, and is due again when its pause ends", () => {
  const interval = 15 * MIN;
  const pauses = [1, 2, 3, 4, 5].map(failures => failurePause(failures, interval));
  assert.deepEqual(pauses, [30 * MIN, 60 * MIN, 120 * MIN, 240 * MIN, 360 * MIN]);
  assert.equal(failurePause(50, interval), MAX_PAUSE_MS);
  assert.equal(MAX_PAUSE_MS, 6 * 60 * MIN);
  assert.equal(isDue(undefined, 1_000), true);
  assert.equal(isDue(memo({nextAt: 5_000}), 4_999), false);
  assert.equal(isDue(memo({nextAt: 5_000}), 5_000), true);
});

test("the status line says when the last fetch was and how many copies failed", () => {
  assert.equal(statusLine(null, "en", 0), "Not fetched yet.");
  assert.equal(statusLine({lastAt: 0, errors: 2, fetched: 4}, "en", 3 * MIN), "Last fetch: 3 min, errors: 2");
  assert.equal(statusLine({lastAt: 0, errors: 0, fetched: 4}, "ru", 3 * MIN), "Последний fetch: 3 мин, ошибки: 0");
  assert.equal(statusLine(null, "ru", 0), "Fetch ещё не выполнялся.");
});

import { backgroundRemote, forgeHosts, skippedLines, standardRefspec } from "../src/core/fetch-watch.ts";

test("the background fetch takes only https and ssh addresses of a host an account is for", () => {
  const hosts = forgeHosts([{kind: "github", origin: "https://api.github.com"}, {kind: "gitlab", origin: "https://git.example.org"}, {kind: "azure", origin: "https://dev.azure.com"}]);
  assert.deepEqual(hosts.sort(), ["dev.azure.com", "git.example.org", "github.com", "ssh.dev.azure.com", "vs-ssh.visualstudio.com"]);
  assert.deepEqual(backgroundRemote("https://github.com/o/r.git", hosts), {transport: "https", host: "github.com"});
  assert.deepEqual(backgroundRemote("git@github.com:o/r.git", hosts), {transport: "ssh", host: "github.com"});
  assert.deepEqual(backgroundRemote("git@ssh.dev.azure.com:v3/org/p/r", hosts), {transport: "ssh", host: "ssh.dev.azure.com"});
  for (const bad of ["https://other.example/o/r", "git@evil.example:o/r", "https://github.com\\@evil.example/o/r", "ext::/abs/script", "fd::3", "/abs/path", "file:///abs/path",
    "../relative", "https://user:pw@github.com/o/r", "https://github.com/o r", "git@github.com:o/r\n"]) assert.equal(backgroundRemote(bad, hosts), null, JSON.stringify(bad));
  assert.equal(backgroundRemote("https://github.com/o/r", []), null);
});

test("only the standard origin fetch setting suits the background fetch", () => {
  assert.equal(standardRefspec(["+refs/heads/*:refs/remotes/origin/*"]), true);
  assert.equal(standardRefspec([" refs/heads/*:refs/remotes/origin/* "]), true);
  for (const bad of [[], ["+refs/heads/*:refs/heads/*"], ["+refs/heads/*:refs/remotes/origin/*", "+refs/pull/*:refs/pull/*"], ["+refs/heads/main:refs/heads/main"], ["+refs/heads/*:refs/remotes/upstream/*"]]) {
    assert.equal(standardRefspec(bad), false, JSON.stringify(bad));
  }
});

test("the skipped copies are listed with a reason in words and a name cleaned of control and direction characters", () => {
  const lines = skippedLines([{copyId: "a", name: "app", code: "UNSUITABLE_GITDIR"}, {copyId: "b", name: "we\u202Eb\n", code: "UNSUITABLE_CONFIG_CHANGED"}, {copyId: "c", name: "x", code: "SOMETHING"}], "en");
  assert.deepEqual(lines, ["app — its Git folder is outside the projects folder", "weU+202EbU+000A — its Git config changed while it was fetched; check it, then return it", "x — not suitable"]);
  assert.equal(skippedLines([{copyId: "a", name: "app", code: "UNSUITABLE_ALTERNATES"}], "ru")[0], "app — она берёт объекты из другого репозитория");
});
