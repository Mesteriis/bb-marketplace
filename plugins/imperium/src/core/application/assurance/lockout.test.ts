// P3B-03 (3), D1204: после каждых 5 неверных подряд — пауза 30 секунд, без удвоения.
import { describe, expect, it } from "vitest";
import { createEnv, count, MIN, T0 } from "../../../../tests/support/assurance-kit.ts";
import { activeLockout, lockoutDurationMs, recordFailure, resetFailures } from "./lockout.ts";

describe("lockoutDurationMs", () => {
  it.each([[5, 30_000], [10, 30_000], [15, 30_000], [20, 30_000], [25, 30_000], [4, 0], [6, 0], [0, 0], [9, 0]])("%i неверных → %i мс", (failures, ms) => {
    expect(lockoutDurationMs(failures)).toBe(ms);
  });
});

describe("recordFailure / activeLockout", () => {
  const fail = (env: ReturnType<typeof createEnv>, now: number) => env.uow.run((tx) => recordFailure(tx, "owner-1|ui", now, "owner"));
  it("четыре неверных — блокировки нет, пятая — пауза 30 секунд", () => {
    const env = createEnv();
    for (let i = 0; i < 4; i++) expect(fail(env, T0)).toMatchObject({ ok: true, value: { lockedUntil: undefined } });
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0))).toBeUndefined();
    const fifth = fail(env, T0);
    expect(fifth).toMatchObject({ ok: true, value: { failures: 5, lockedUntil: T0 + 30_000 } });
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0 + 29_000))).toBe(T0 + 30_000);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0 + 30_001))).toBeUndefined();
  });
  it("M07: граница блокировки — в until−1 заблокирован, в until уже нет", () => {
    const env = createEnv();
    for (let i = 0; i < 5; i++) fail(env, T0);
    const until = T0 + 30_000;
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", until - 1))).toBe(until);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", until))).toBeUndefined();
  });
  it("следующая серия из пяти — снова 30 секунд", () => {
    const env = createEnv();
    for (let i = 0; i < 5; i++) fail(env, T0);
    const later = T0 + 16 * MIN;
    for (let i = 0; i < 4; i++) expect(fail(env, later)).toMatchObject({ ok: true, value: { lockedUntil: undefined } });
    expect(fail(env, later)).toMatchObject({ ok: true, value: { failures: 10, lockedUntil: later + 30_000 } });
  });
  it("успех сбрасывает счётчик; серия начинается заново", () => {
    const env = createEnv();
    for (let i = 0; i < 4; i++) fail(env, T0);
    env.uow.run((tx) => resetFailures(tx, "owner-1|ui", T0));
    for (let i = 0; i < 4; i++) fail(env, T0);
    expect(env.uow.read((r) => activeLockout(r, "owner-1|ui", T0))).toBeUndefined();
    expect(fail(env, T0)).toMatchObject({ ok: true, value: { failures: 5, lockedUntil: T0 + 30_000 } });
    expect(count(env, "approval_lockout")).toBe(1);
  });
});
