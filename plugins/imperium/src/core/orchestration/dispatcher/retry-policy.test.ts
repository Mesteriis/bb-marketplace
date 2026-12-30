// P3D-01: политика повтора (data-schema.md §7a `retry_policy`). Ожидания — литералы.
import { describe, expect, it } from "vitest";
import { DEFAULT_RETRY_POLICY, decideRetry, parseRetryPolicy } from "./retry-policy.ts";

const P = { maxAttempts: 4, backoffMs: [1000, 2000, 4000] };

describe("decideRetry", () => {
  it("задержки 1000/2000/4000 на попытках 1..3 от момента отказа", () => {
    expect(decideRetry(P, 1, 10_000)).toEqual({ retry: true, nextAt: 11_000 });
    expect(decideRetry(P, 2, 11_000)).toEqual({ retry: true, nextAt: 13_000 });
    expect(decideRetry(P, 3, 13_000)).toEqual({ retry: true, nextAt: 17_000 });
  });
  it("последняя задержка повторяется, если список короче числа попыток", () => {
    expect(decideRetry({ maxAttempts: 9, backoffMs: [500, 700] }, 5, 0)).toEqual({ retry: true, nextAt: 700 });
  });
  it("попытки исчерпаны: attempts ≥ maxAttempts → retry=false", () => {
    expect(decideRetry(P, 4, 0)).toEqual({ retry: false });
    expect(decideRetry(P, 5, 0)).toEqual({ retry: false });
  });
  it("пустой список задержек — повтор сразу", () => {
    expect(decideRetry({ maxAttempts: 3, backoffMs: [] }, 1, 50)).toEqual({ retry: true, nextAt: 50 });
  });
});

describe("parseRetryPolicy", () => {
  it("строка таблицы → политика", () => {
    expect(parseRetryPolicy({ max_attempts: 4, backoff_json: "[1000,2000,4000]" })).toEqual(P);
  });
  it("R-09: backoff_json = NULL → задержки по умолчанию при своём max_attempts (не мгновенный повтор)", () => {
    expect(parseRetryPolicy({ max_attempts: 2, backoff_json: null })).toEqual({ maxAttempts: 2, backoffMs: [1000, 2000, 4000, 8000] });
  });
  it("повреждённая строка → политика по умолчанию (повтор не уходит в бесконечность)", () => {
    expect(parseRetryPolicy({ max_attempts: 0, backoff_json: "[1000]" })).toEqual(DEFAULT_RETRY_POLICY);
    expect(parseRetryPolicy({ max_attempts: 3, backoff_json: "не json" })).toEqual(DEFAULT_RETRY_POLICY);
    expect(parseRetryPolicy({ max_attempts: 3, backoff_json: '[1000,-5]' })).toEqual(DEFAULT_RETRY_POLICY);
    expect(parseRetryPolicy({ max_attempts: 3, backoff_json: '{"a":1}' })).toEqual(DEFAULT_RETRY_POLICY);
  });
  it("политика по умолчанию — литерал", () => {
    expect(DEFAULT_RETRY_POLICY).toEqual({ maxAttempts: 5, backoffMs: [1000, 2000, 4000, 8000] });
  });
});
