// The nightly copy as a GitHub release (owner's decision 05.12.2026) against a stand-in gh: a draft release, the SQLite file
// uploaded, its size and SHA-256 checked against the local file, then published; only then the retention runs, and it
// deletes only automatic copies (release and tag), never the git history, manual copies or other releases.
import assert from "node:assert/strict";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BackupFailure } from "../../src/adapters/bb/github-backup/failure.ts";
import { pruneGithubReleases, publishGithubRelease, uploadTimeoutMs } from "../../src/adapters/bb/github-backup/publish.ts";

const abort = new AbortController().signal;
const repo = "repos/Mesteriis/ledger-backups";
const run1 = "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01";
// sha256("fixture")
const fixtureSha = "f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d";

type Release = { id: number; tag_name: string; name: string; draft: boolean; assets: { name: string; state: string; size: number; digest: string | null }[] };
/** A stand-in for gh: the repository's releases and tags in memory, every call recorded without its token. */
function fakeGh(releases: Release[], tags: string[], options: { digest?: (size: number) => string | null; failUpload?: boolean; failDelete?: number; size?: number } = {}) {
  const calls: string[] = [];
  let next = 900;
  const timeouts: Record<string, number | undefined> = {};
  const run = async (args: string[], token?: string, timeout?: number) => {
    assert.ok(token === undefined || token === "fixture-token");
    const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
    const path = args.find(arg => arg.startsWith("repos/") || arg.startsWith("https://")) ?? args.at(-1)!;
    if (args[0] === "auth") { calls.push("GET auth"); return "fixture-token\n"; }
    calls.push(`${method} ${path.replace("https://uploads.github.com/", "uploads:")}`);
    timeouts[`${method} ${path.replace(/\?.*$/u, "").replace("https://uploads.github.com/", "uploads:")}`] = timeout;
    if (path === "user") return JSON.stringify({ login: "Mesteriis" });
    if (path === repo) return JSON.stringify({ full_name: "Mesteriis/ledger-backups", private: true, visibility: "private" });
    if (method === "POST" && path === `${repo}/releases`) {
      const body = JSON.parse(await import("node:fs/promises").then(fs => fs.readFile(args[args.indexOf("--input") + 1], "utf8")));
      const release = { id: next++, tag_name: body.tag_name, name: body.name, draft: body.draft, assets: [] };
      releases.push(release);
      return JSON.stringify({ id: release.id, tag_name: release.tag_name, draft: release.draft });
    }
    const upload = /^https:\/\/uploads\.github\.com\/repos\/Mesteriis\/ledger-backups\/releases\/(\d+)\/assets\?name=(.+)$/u.exec(path);
    if (upload) {
      if (options.failUpload) throw Object.assign(new Error("gh: token ghp_secret"), { code: 1, stderr: "HTTP 502" });
      const size = (await import("node:fs/promises").then(fs => fs.stat(args[args.indexOf("--input") + 1]))).size;
      const asset = { name: upload[2], state: "uploaded", size: options.size ?? size, digest: options.digest ? options.digest(size) : `sha256:${fixtureSha}` };
      releases.find(row => row.id === Number(upload[1]))!.assets.push(asset);
      return JSON.stringify(asset);
    }
    const one = new RegExp(`^${repo}/releases/(\\d+)$`, "u").exec(path);
    if (one && method === "PATCH") {
      const release = releases.find(row => row.id === Number(one[1]))!;
      release.draft = false;
      tags.push(release.tag_name);
      return JSON.stringify({ id: release.id, tag_name: release.tag_name, draft: false });
    }
    if (one && method === "DELETE") {
      if (options.failDelete === Number(one[1])) throw Object.assign(new Error("gh: secret"), { code: 1, stderr: "HTTP 500" });
      releases.splice(releases.findIndex(row => row.id === Number(one[1])), 1);
      return "";
    }
    if (path.startsWith(`${repo}/releases?`)) return releases.map(row => JSON.stringify(row)).join("\n");
    if (path.startsWith(`${repo}/git/matching-refs/tags/ledger-auto-`)) return tags.filter(tag => tag.startsWith("ledger-auto-")).map(tag => `refs/tags/${tag}`).join("\n");
    const ref = new RegExp(`^${repo}/git/refs/tags/(.+)$`, "u").exec(path);
    if (ref && method === "DELETE") { tags.splice(tags.indexOf(ref[1]), 1); return ""; }
    throw new Error(`unexpected gh call: ${args.join(" ")}`);
  };
  return { run, calls, timeouts };
}

async function snapshot(t: { after(fn: () => unknown): void }, content = "fixture") {
  const dir = await mkdtemp(join(tmpdir(), "ledger-release-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const path = join(dir, "data.sqlite");
  await writeFile(path, content);
  return path;
}

test("копия: черновик выпуска → файл → сверка размера и SHA-256 → публикация; тег узнаваем", async t => {
  const path = await snapshot(t);
  const releases: Release[] = [];
  const tags: string[] = [];
  const ok = fakeGh(releases, tags);
  const result = await publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, ok.run);
  assert.deepEqual(result, { tag: `ledger-auto-20261206T030005Z-${run1}`, releaseId: 900, sizeBytes: 7, sha256: fixtureSha, hashChecked: true });
  assert.deepEqual(ok.calls, ["GET auth", "GET user", `GET ${repo}`, `GET ${repo}/releases?per_page=100`, `POST ${repo}/releases`,
    `POST uploads:${repo}/releases/900/assets?name=ledger-auto-20261206T030005Z-${run1}.sqlite`, `PATCH ${repo}/releases/900`]);
  assert.deepEqual(releases.map(row => [row.tag_name, row.name, row.draft, row.assets.map(asset => asset.name)]),
    [[`ledger-auto-20261206T030005Z-${run1}`, `ledger-auto-20261206T030005Z-${run1}`, false, [`ledger-auto-20261206T030005Z-${run1}.sqlite`]]]);
  assert.deepEqual(tags, [`ledger-auto-20261206T030005Z-${run1}`]);
});

// Review 1 of the second queue, finding 5: the run's own draft does not stay behind a failed check.
test("хеш загруженного файла не совпал — код verify, свой только что созданный черновик удалён, тега нет", async t => {
  const path = await snapshot(t);
  const releases: Release[] = [];
  const tags: string[] = [];
  const gh = fakeGh(releases, tags, { digest: () => `sha256:${"0".repeat(64)}` });
  await assert.rejects(publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, gh.run),
    (error: unknown) => error instanceof BackupFailure && error.code === "verify");
  assert.deepEqual(releases, []);
  assert.deepEqual(tags, []);
  assert.equal(gh.calls.at(-1), `DELETE ${repo}/releases/900`);
});

test("черновик не удалился — следующий запуск убирает свои осиротевшие черновики до загрузки, чужие не трогает", async t => {
  const path = await snapshot(t);
  const releases: Release[] = [];
  const tags: string[] = [];
  const first = fakeGh(releases, tags, { digest: () => `sha256:${"0".repeat(64)}`, failDelete: 900 });
  await assert.rejects(publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, first.run), { code: "verify" });
  assert.deepEqual(releases.map(row => [row.id, row.draft]), [[900, true]]);
  releases.push({ id: 5, tag_name: "v-draft", name: "Чужой черновик", draft: true, assets: [] });
  const second = fakeGh(releases, tags);
  const run2 = "1c1d8b62-9b4a-4d82-8e1c-4c8c5a0a0b02";
  await publishGithubRelease(await snapshot(t), "2026-12-07T03:00:05.000Z", run2, abort, second.run);
  assert.deepEqual(releases.map(row => [row.tag_name, row.draft]), [["v-draft", true], [`ledger-auto-20261207T030005Z-${run2}`, false]]);
  assert.ok(second.calls.indexOf(`DELETE ${repo}/releases/900`) < second.calls.indexOf(`POST ${repo}/releases`));
});

test("GitHub не дал хеш или формат иной — копия принята по размеру с пометкой «хеш не сверён»", async t => {
  for (const digest of [null, "md5:abc", "sha256:XYZ"]) {
    const releases: Release[] = [];
    const gh = fakeGh(releases, [], { digest: () => digest });
    const result = await publishGithubRelease(await snapshot(t), "2026-12-06T03:00:05.000Z", run1, abort, gh.run);
    assert.deepEqual([result.sizeBytes, result.hashChecked], [7, false], String(digest));
    assert.deepEqual(releases.map(row => row.draft), [false]);
  }
});

test("размер загруженного файла не совпал — verify даже без хеша; черновик удалён", async t => {
  const path = await snapshot(t);
  const releases: Release[] = [];
  const gh = fakeGh(releases, [], { digest: () => null, size: 6 });
  await assert.rejects(publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, gh.run), { code: "verify" });
  assert.deepEqual(releases, []);
});

// Finding 6: the upload has its own time limit, in proportion to the size; every other gh call keeps 120 s.
test("предел времени загрузки: 120 с плюс секунда на каждый МиБ; прочие вызовы gh — 120 с", async t => {
  assert.deepEqual([uploadTimeoutMs(0), uploadTimeoutMs(7), uploadTimeoutMs(600 * 1024 * 1024), uploadTimeoutMs(2_147_483_647)],
    [120_000, 121_000, 720_000, 2_168_000]);
  const path = await snapshot(t);
  const gh = fakeGh([], []);
  await publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, gh.run);
  assert.equal(gh.timeouts[`POST uploads:${repo}/releases/900/assets`], 121_000);
  assert.equal(gh.timeouts[`POST ${repo}/releases`], undefined);
});

test("предел файла выпуска 2 ГиБ: больше — too_large с размером и пределом до первого вызова gh", async t => {
  const path = await snapshot(t, "");
  await truncate(path, 2_147_483_648);
  let calls = 0;
  await assert.rejects(publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, async () => { calls++; return ""; }),
    (error: unknown) => error instanceof BackupFailure && error.code === "too_large" && error.sizeBytes === 2_147_483_648 && error.limitBytes === 2_147_483_647);
  assert.equal(calls, 0);
});

test("сбой загрузки: HTTP 502, текст gh не сохраняется", async t => {
  const path = await snapshot(t);
  const gh = fakeGh([], [], { failUpload: true });
  await assert.rejects(publishGithubRelease(path, "2026-12-06T03:00:05.000Z", run1, abort, gh.run),
    (error: unknown) => error instanceof BackupFailure && error.code === "upload" && error.httpStatus === 502 && !error.message.includes("ghp_"));
});

const asset = (tag: string) => [{ name: `${tag}.sqlite`, state: "uploaded", size: 7, digest: "sha256:x" }];
const auto = (stamp: string, id: number, draft = false): Release => {
  const tag = `ledger-auto-${stamp}-${run1}`;
  return { id, tag_name: tag, name: tag, draft, assets: draft ? [] : asset(tag) };
};

test("очистка: удаляет по правилу только автоматические копии — выпуск и тег; чужие выпуски, ручные копии и теги не трогает", async t => {
  const releases: Release[] = [
    auto("20261001T030000Z", 1), auto("20261031T030000Z", 2), auto("20261104T030000Z", 3), auto("20261206T030000Z", 4),
    auto("20261205T090000Z", 5, true),
    { id: 6, tag_name: "v1.0.0", name: "Ledger 1.0", draft: false, assets: [{ name: "ledger.zip", state: "uploaded", size: 1, digest: null }] },
    { id: 7, tag_name: "ledger-manual-20261001", name: "Ручная копия", draft: false, assets: [{ name: "data.sqlite", state: "uploaded", size: 1, digest: null }] },
    // An automatic-looking tag whose release name or file was changed by hand: not ours any more.
    { ...auto("20261002T030000Z", 8), name: "Оставить навсегда" },
  ];
  const tags = ["v1.0.0", "ledger-manual-20261001", ...releases.filter(row => !row.draft).map(row => row.tag_name).filter(tag => tag.startsWith("ledger-auto-")),
    `ledger-auto-20260901T030000Z-${run1}`];
  const gh = fakeGh(releases, tags);
  const result = await pruneGithubReleases("2026-12-06T03:00:10.000Z", `ledger-auto-20261206T030000Z-${run1}`, abort, gh.run);
  assert.deepEqual(result, { deleted: 3, failed: 0 });
  assert.deepEqual(releases.map(row => row.id), [2, 3, 4, 6, 7, 8]);
  // The orphan tag of an earlier interrupted clean-up goes too; v1.0.0 and the manual tag stay.
  assert.deepEqual(tags.sort(), ["ledger-auto-20261002T030000Z-" + run1, "ledger-auto-20261031T030000Z-" + run1, "ledger-auto-20261104T030000Z-" + run1,
    "ledger-auto-20261206T030000Z-" + run1, "ledger-manual-20261001", "v1.0.0"].sort());
  assert.equal(gh.calls.some(call => call.includes("contents/")), false);
});

test("очистка: сбой удаления одного выпуска — остальные удалены, сбой посчитан; следующий запуск доделывает", async t => {
  const releases = [auto("20261001T030000Z", 1), auto("20261002T030000Z", 2), auto("20261206T030000Z", 4)];
  const tags = releases.map(row => row.tag_name);
  const first = fakeGh(releases, tags, { failDelete: 1 });
  assert.deepEqual(await pruneGithubReleases("2026-12-06T03:00:10.000Z", releases[2].tag_name, abort, first.run), { deleted: 0, failed: 1 });
  assert.deepEqual(releases.map(row => row.id), [1, 2, 4]);
  const second = fakeGh(releases, tags);
  assert.deepEqual(await pruneGithubReleases("2026-12-06T03:00:10.000Z", releases[2].tag_name, abort, second.run), { deleted: 1, failed: 0 });
  assert.deepEqual(releases.map(row => row.id), [2, 4]);
});

test("очистка никогда не удаляет только что загруженную копию, даже если часы поставили её раньше другой копии того же дня", async () => {
  const releases = [auto("20261206T030000Z", 1), auto("20261206T040000Z", 2)];
  const tags = releases.map(row => row.tag_name);
  const gh = fakeGh(releases, tags);
  await pruneGithubReleases("2026-12-06T04:00:10.000Z", releases[0].tag_name, abort, gh.run);
  assert.deepEqual(releases.map(row => row.id), [1, 2]);
});
