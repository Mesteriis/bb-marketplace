// P7-14, проверки (3), (9), (10): таблица результатов по критерию и кандидат запуска. Ожидания — литералы карточки;
// отпечатки посчитаны `shasum` вне проверяемого кода.
import { describe, expect, it } from "vitest";
import type { CheckObservation, FileAnswer, ObservedCriterion } from "../ports/file-check.ts";
import { candidateOf, judge, type Expectation } from "./file-check.ts";

const TEXT = "Готово: отчёт";
const SHA = "035cb64778ed3b3a94308b80b8cb8c7fd1ebe56c32dd82059b66f22d91961263";
const OTHER = "0".repeat(64);
const CANDIDATE = "files:2b45b48929bf96ff00f5ded4efd15403342a7ae327906353ce61d92e71971661";

const content = (over: Partial<Extract<FileAnswer, { kind: "content" }>> = {}): FileAnswer =>
  ({ kind: "content", path: "/w/t1/REPORT.md", content: TEXT, contentEncoding: "utf8", sha256: SHA, sizeBytes: 24, ...over });
const item = (path: string, answer: FileAnswer | null, id = "k1"): ObservedCriterion =>
  ({ criterionId: id, version: 1, path, read: answer === null ? null : { hostId: "h1", rootPath: "/w/t1", answer } });
const seen = (criteria: readonly ObservedCriterion[], over: Partial<CheckObservation> = {}): CheckObservation => ({
  commandId: "c1", attemptId: "at1", threadId: "th1", attemptHostId: "h1", lastRunNo: 0,
  environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" }, criteria,
  versions: { bb_version: "0.52.0", sdk_version: "0.6.255", host_version: "15.0" }, simulated: false, startedAt: 1, finishedAt: 2, ...over,
});

const contains: Expectation = { kind: "contains", value: "Готово" };
const verdict = (answer: FileAnswer | null, expect: Expectation = contains, over: Partial<CheckObservation> = {}) => {
  const criterion = item("REPORT.md", answer);
  return judge(seen([criterion], over), criterion, expect);
};
const known = (result: "pass" | "fail", reason: string | null, sha256: string | null = SHA, sizeBytes: number | null = 24) => ({ result, reason, sha256, sizeBytes });
const unknown = (result: "blocked" | "inconclusive", reason: string) => ({ result, reason, sha256: null, sizeBytes: null });

describe("(3) таблица результатов: побеждает первая строка", () => {
  it.each([
    ["окружения нет", { environment: null }],
    ["пути рабочей копии нет", { environment: { environmentId: "env1", hostId: "h1", path: "" } }],
    ["host окружения не равен host попытки", { environment: { environmentId: "env1", hostId: "h2", path: "/w/t1" } }],
  ])("%s → blocked, workspace_unavailable", (_name, over) => {
    expect(verdict(content(), contains, over)).toEqual(unknown("blocked", "workspace_unavailable"));
    expect(verdict({ kind: "missing" }, contains, over)).toEqual(unknown("blocked", "workspace_unavailable"));
  });

  it("чтения нет при готовой рабочей копии — inconclusive, read_failed", () => {
    expect(verdict(null)).toEqual(unknown("inconclusive", "read_failed"));
  });

  it("ENOENT → fail, file_missing", () => {
    expect(verdict({ kind: "missing" })).toEqual(known("fail", "file_missing", null, null));
  });

  it("иной отказ чтения → inconclusive, read_failed, а не «файла нет»", () => {
    expect(verdict({ kind: "failed" })).toEqual(unknown("inconclusive", "read_failed"));
  });

  it.each([["/w/other/REPORT.md"], ["/w/t1/other.md"], ["/w/t1/../x/REPORT.md"], ["REPORT.md"]])("путь ответа %j → path_outside", (path) => {
    expect(verdict(content({ path }))).toEqual(unknown("inconclusive", "path_outside"));
  });

  it("корень с завершающей косой чертой читается тем же путём", () => {
    expect(verdict(content(), contains, { environment: { environmentId: "env1", hostId: "h1", path: "/w/t1/" } })).toEqual(known("pass", null));
  });

  it.each([["sha256 не hex", { sha256: "XY" }], ["размер отрицательный", { sizeBytes: -1 }], ["размер дробный", { sizeBytes: 1.5 }]])(
    "негодный ответ (%s) → read_failed", (_name, over) => {
      expect(verdict(content(over))).toEqual(unknown("inconclusive", "read_failed"));
    });

  it("1 048 577 байт → file_too_large; ровно 1 048 576 судится по виду", () => {
    expect(verdict(content({ sizeBytes: 1_048_577 }), { kind: "exists", value: null })).toEqual(unknown("inconclusive", "file_too_large"));
    expect(verdict(content({ sizeBytes: 1_048_576 }), { kind: "exists", value: null })).toEqual(known("pass", null, SHA, 1_048_576));
  });

  it("exists на прочитанном файле — pass", () => {
    expect(verdict(content({ content: "", sizeBytes: 0 }), { kind: "exists", value: null })).toEqual(known("pass", null, SHA, 0));
  });

  it("sha256: равен ожиданию — pass, иной — hash_mismatch", () => {
    expect(verdict(content(), { kind: "sha256", value: SHA })).toEqual(known("pass", null));
    expect(verdict(content(), { kind: "sha256", value: OTHER })).toEqual(known("fail", "hash_mismatch"));
  });

  it("contains: есть — pass, нет — text_missing; base64 → not_text, даже когда байты совпали бы", () => {
    expect(verdict(content())).toEqual(known("pass", null));
    expect(verdict(content({ content: "Черновик" }))).toEqual(known("fail", "text_missing"));
    expect(verdict(content({ content: "Готово", contentEncoding: "base64" }))).toEqual(unknown("inconclusive", "not_text"));
  });
});

describe("(9), (10) кандидат запуска — отпечаток прочитанного", () => {
  it("сквозной литерал: один файл", () => {
    expect(candidateOf(seen([item("REPORT.md", content())]))).toBe(CANDIDATE);
  });

  const a = () => item("A.md", content({ path: "/w/t1/A.md", sha256: "a".repeat(64) }), "k1");
  const b = () => item("B.md", { kind: "missing" }, "k2");

  it("порядок критериев не меняет кандидата; отсутствие файла входит словом absent", () => {
    // printf '[["A.md","a…a"],["B.md","absent"]]' | shasum -a 256
    const expected = "files:d8480ecdfe300a903ee947ac2541e210a574e44c1d4daae740007dc28f910c28";
    expect([candidateOf(seen([a(), b()])), candidateOf(seen([b(), a()]))]).toEqual([expected, expected]);
  });

  it("изменённый файл даёт другое значение", () => {
    expect(candidateOf(seen([item("REPORT.md", content({ sha256: OTHER }))]))).not.toBe(CANDIDATE);
  });

  it.each([
    ["отказ чтения", { kind: "failed" } as FileAnswer],
    ["слишком большой файл", content({ path: "/w/t1/B.md", sizeBytes: 1_048_577 })],
    ["путь вне копии", content({ path: "/w/other/B.md" })],
  ])("содержимое одного файла неизвестно (%s) — кандидата нет", (_name, answer) => {
    expect(candidateOf(seen([a(), item("B.md", answer, "k2")]))).toBeNull();
  });

  it("рабочей копии нет либо критериев нет — кандидата нет", () => {
    expect(candidateOf(seen([a()], { environment: null }))).toBeNull();
    expect(candidateOf(seen([]))).toBeNull();
  });
});
