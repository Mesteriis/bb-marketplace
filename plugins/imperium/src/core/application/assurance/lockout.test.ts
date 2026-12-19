// P3B-03 (3): блокировка A2 после 5 неверных подряд — 15 минут с удвоением (ADR-0011 §2.3 п.3).
import { describe, expect, it } from "vitest";
import { createEnv, count, MIN, T0 } from "../../../../tests/support/assurance-kit.ts";
import { activeLockout, lockoutDurationMs, recordFailure, resetFailures } from "./lockout.ts";

describe("lockoutDurationMs", () => {
  it.each([[5, 15 * MIN], [10, 30 * MIN], [15, 60 * MIN], [20, 60 * MIN], [25, 60 * MIN], [4, 0], [6, 0], [0, 0], [9, 0]])("%i неверных → %i мс", (failures, ms) => {
    expect(lockoutDurationMs(failures)).toBe(ms);
  });
  it("потолок — 1 час (T301, S-01): 10 → 30 мин, 20 и далее — 60 мин", () => {
    expect(lockoutDurationMs(10)).toBe(30 * MIN);
    expect(lockoutDurationMs(5 * 30)).toBe(60 * MIN);
  });
});

describe("recordFailure / activeLockout", () => {
  const fail = (env: ReturnType<typeof createEnv>, now: number) => env.uow.run((tx) => recordFailure(tx, "owner-1|ui", now, "owner"));
  it("четыре неверных — блокировки нет, пятая — на 15 минут", () => {
    const env = createEnv();
    for (let i = 0; i < 4; i++) expect(fail(env, T0)).toMatchObject({ ok: true, value: { lockedUntil: undefined } });
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0))).toBeUndefined();
    const fifth = fail(env, T0);
    expect(fifth).toMatchObject({ ok: true, value: { failures: 5, lockedUntil: T0 + 15 * MIN } });
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0 + 14 * MIN))).toBe(T0 + 15 * MIN);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0 + 15 * MIN + 1))).toBeUndefined();
  });
  it("M07: граница блокировки — в until−1 заблокирован, в until уже нет", () => {
    const env = createEnv();
    for (let i = 0; i < 5; i++) fail(env, T0);
    const until = T0 + 15 * MIN;
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", until - 1))).toBe(until);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", until))).toBeUndefined();
  });
  it("следующая серия из пяти — на 30 минут", () => {
    const env = createEnv();
    for (let i = 0; i < 5; i++) fail(env, T0);
    const later = T0 + 16 * MIN;
    for (let i = 0; i < 4; i++) expect(fail(env, later)).toMatchObject({ ok: true, value: { lockedUntil: undefined } });
    expect(fail(env, later)).toMatchObject({ ok: true, value: { failures: 10, lockedUntil: later + 30 * MIN } });
  });
  it("успех сбрасывает счётчик; серия начинается заново с 15 минут", () => {
    const env = createEnv();
    for (let i = 0; i < 4; i++) fail(env, T0);
    env.uow.run((tx) => resetFailures(tx, "owner-1|ui", T0));
    for (let i = 0; i < 4; i++) fail(env, T0);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0))).toBeUndefined();
    expect(fail(env, T0)).toMatchObject({ ok: true, value: { failures: 5, lockedUntil: T0 + 15 * MIN } });
    expect(count(env, "approval_lockout")).toBe(1);
  });
});
