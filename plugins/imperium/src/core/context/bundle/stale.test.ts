import { describe, expect, it } from "vitest";
import { evaluateAttemptStart, markStale } from "./stale.ts";
import type { Bundle, BundleItem } from "./build.ts";

// Пакет на ревизии contractRevId, с опциональным пунктом вида contract (поля переопределяются).
const bundle = (taskId: string, contractRevId: string, contract?: Partial<BundleItem>): Bundle => ({
  projectId: "p-alpha",
  taskId,
  contractRevId,
  state: "current",
  manifestHash: "0".repeat(64),
  inlineBytes: 0,
  excluded: [],
  items: contract
    ? [
        {
          id: "c-req",
          kind: "contract",
          category: "rules",
          scope: "shared",
          author: "owner",
          access: "project",
          sourceUri: "contract://c-req",
          version: "v1",
          sizeBytes: 1,
          included: "inline",
          ...contract,
        } as BundleItem,
      ]
    : [],
});

// Смена контракта: все заменённые ревизии и новая. Требование: проверка (3) карточки, ruling T1131 п. 5.
const change = { contractId: "c-req", replacedRevIds: ["01ARZ3NDEKTSV4RRFFQ69G5FAV"], toRevId: "01BX5ZZKBKACTAV9WEVGEMMVRY" };

describe("markStale: смена контракта помечает все затронутые пакеты (проверка 3, R14-04, A11)", () => {
  it("пакет на непосредственной прежней ревизии rev-1 становится stale; задача требует обновления", () => {
    const r = markStale([bundle("t1", "01ARZ3NDEKTSV4RRFFQ69G5FAV")], change);
    expect(r.bundles[0]?.state).toBe("stale");
    expect(r.staleTaskIds).toEqual(["t1"]);
  });

  it("цепочка rev1 → rev2 → rev3: пакет на rev1 и на rev2 устаревают, пакет на rev3 — нет", () => {
    const chain = { contractId: "c-req", replacedRevIds: ["01ARZ3NDEKTSV4RRFFQ69G5FAV", "01BX5ZZKBKACTAV9WEVGEMMVRY"], toRevId: "01CSJ6MBR2M7YBPPEDEZ1Z0J9G" };
    const r = markStale([bundle("a", "01ARZ3NDEKTSV4RRFFQ69G5FAV"), bundle("b", "01BX5ZZKBKACTAV9WEVGEMMVRY"), bundle("c", "01CSJ6MBR2M7YBPPEDEZ1Z0J9G")], chain);
    expect(r.bundles.map((b) => b.state)).toEqual(["stale", "stale", "current"]);
    expect(r.staleTaskIds).toEqual(["a", "b"]);
  });

  it("пакет с пунктом контракта c-req прежней версии устаревает", () => {
    const r = markStale([bundle("t2", "01BX5ZZKBKACTAV9WEVGEMMVRY", { version: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })], change);
    expect(r.bundles[0]?.state).toBe("stale");
  });

  it("контракт, заданный только hash (без version), устаревает, если hash — заменённая ревизия", () => {
    const h = "b".repeat(64);
    const byHash = { contractId: "c-req", replacedRevIds: [h], toRevId: "c".repeat(64) };
    const r = markStale([bundle("t6", "7ZZZZZZZZZZZZZZZZZZZZZZZZZ", { version: undefined, hash: h })], byHash);
    expect(r.bundles[0]?.state).toBe("stale");
    expect(r.staleTaskIds).toEqual(["t6"]);
  });

  it("контракт по hash, не входящий в заменённые ревизии, не устаревает", () => {
    const byHash = { contractId: "c-req", replacedRevIds: ["b".repeat(64)], toRevId: "c".repeat(64) };
    const r = markStale([bundle("t7", "7ZZZZZZZZZZZZZZZZZZZZZZZZZ", { version: undefined, hash: "d".repeat(64) })], byHash);
    expect(r.bundles[0]?.state).toBe("current");
  });

  it("пакет уже на новой ревизии rev-2 остаётся current; задача не требует обновления", () => {
    const r = markStale([bundle("t3", "01BX5ZZKBKACTAV9WEVGEMMVRY")], change);
    expect(r.bundles[0]?.state).toBe("current");
    expect(r.staleTaskIds).toEqual([]);
  });

  it("если toRevId уже стоит в пакете, пакет не помечается (смена без изменения)", () => {
    const same = { contractId: "c-req", replacedRevIds: ["01BX5ZZKBKACTAV9WEVGEMMVRY"], toRevId: "01BX5ZZKBKACTAV9WEVGEMMVRY" };
    const r = markStale([bundle("t8", "01BX5ZZKBKACTAV9WEVGEMMVRY")], same);
    expect(r.bundles[0]?.state).toBe("current");
  });

  it("пункт другого вида с тем же id и версией не считается контрактом", () => {
    const r = markStale([bundle("t4", "01BX5ZZKBKACTAV9WEVGEMMVRY", { kind: "decision" })], change);
    expect(r.bundles[0]?.state).toBe("current");
  });

  it("пункт контракта другого id не затрагивается", () => {
    const r = markStale([bundle("t5", "01BX5ZZKBKACTAV9WEVGEMMVRY", { id: "c-other" })], change);
    expect(r.bundles[0]?.state).toBe("current");
  });

  it("список затронутых задач без повторов; пакеты в том же порядке", () => {
    const r = markStale(
      [bundle("a", "01ARZ3NDEKTSV4RRFFQ69G5FAV"), bundle("b", "01BX5ZZKBKACTAV9WEVGEMMVRY"), bundle("a", "01ARZ3NDEKTSV4RRFFQ69G5FAV", { id: "c-req" })],
      change,
    );
    expect(r.staleTaskIds).toEqual(["a"]);
    expect(r.bundles.map((b) => b.state)).toEqual(["stale", "current", "stale"]);
  });

  it("входные пакеты не мутируются", () => {
    const b1 = bundle("t1", "01ARZ3NDEKTSV4RRFFQ69G5FAV");
    markStale([b1], change);
    expect(b1.state).toBe("current");
  });
});

// P7-01c, литералы (1)–(5): ревизии A, B, C в порядке выпуска; toRevId среди заменённых не отменяет смену.
const A = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const B = "01BX5ZZKBKACTAV9WEVGEMMVRY";
const C = "01CSJ6MBR2M7YBPPEDEZ1Z0J9G";

describe("P7-01c: отставшие пакеты при toRevId среди заменённых (карточка P7-01c, литералы (1)–(5))", () => {
  it("(1) смена {replacedRevIds:[A,B], toRevId:B}: пакет на A — stale и его задача в staleTaskIds; пакет на B — current", () => {
    const r = markStale([bundle("ta", A), bundle("tb", B)], { contractId: "c-req", replacedRevIds: [A, B], toRevId: B });
    expect(r.bundles.map((b) => b.state)).toEqual(["stale", "current"]);
    expect(r.staleTaskIds).toEqual(["ta"]);
  });

  it("(2) возврат {replacedRevIds:[A,B], toRevId:A}: пакет на B — stale; пакет на A — current", () => {
    const r = markStale([bundle("tb", B), bundle("ta", A)], { contractId: "c-req", replacedRevIds: [A, B], toRevId: A });
    expect(r.bundles.map((b) => b.state)).toEqual(["stale", "current"]);
    expect(r.staleTaskIds).toEqual(["tb"]);
  });

  it("(3) смена {replacedRevIds:[A,B], toRevId:C}: A и B — stale, C — current", () => {
    const r = markStale([bundle("ta", A), bundle("tb", B), bundle("tc", C)], { contractId: "c-req", replacedRevIds: [A, B], toRevId: C });
    expect(r.bundles.map((b) => b.state)).toEqual(["stale", "stale", "current"]);
    expect(r.staleTaskIds).toEqual(["ta", "tb"]);
  });

  it("(4) смена {replacedRevIds:[B], toRevId:B}: пакет на B — current; затронутых нет", () => {
    const r = markStale([bundle("tb", B)], { contractId: "c-req", replacedRevIds: [B], toRevId: B });
    expect(r.bundles[0]?.state).toBe("current");
    expect(r.staleTaskIds).toEqual([]);
  });

  it("(5) пакет на B с пунктом контракта version=A при смене из (1) — stale; с version=B — current", () => {
    const change1 = { contractId: "c-req", replacedRevIds: [A, B], toRevId: B };
    expect(markStale([bundle("t5a", B, { version: A })], change1).bundles[0]?.state).toBe("stale");
    expect(markStale([bundle("t5b", B, { version: B })], change1).bundles[0]?.state).toBe("current");
  });

  it("пункт контракта, заданный hash=A при toRevId=B, — stale; hash=B (равен toRevId) — current", () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const change1 = { contractId: "c-req", replacedRevIds: [hashA, hashB], toRevId: hashB };
    expect(markStale([bundle("h1", B, { version: undefined, hash: hashA })], change1).bundles[0]?.state).toBe("stale");
    expect(markStale([bundle("h2", B, { version: undefined, hash: hashB })], change1).bundles[0]?.state).toBe("current");
  });
});

describe("evaluateAttemptStart: stale-пакет не стартует без подтверждения (A11)", () => {
  const stale = { ...bundle("t1", "01ARZ3NDEKTSV4RRFFQ69G5FAV"), state: "stale" as const };

  it("stale без подтверждения — blocked stale_bundle_unconfirmed", () => {
    expect(evaluateAttemptStart(stale, { acknowledgedStale: false })).toEqual({
      decision: "blocked",
      code: "stale_bundle_unconfirmed",
    });
  });

  it("stale с подтверждением стартует и несёт предупреждение stale_bundle", () => {
    expect(evaluateAttemptStart(stale, { acknowledgedStale: true })).toEqual({
      decision: "start",
      warnings: ["stale_bundle"],
    });
  });

  it("current стартует без предупреждений", () => {
    expect(evaluateAttemptStart(bundle("t1", "01BX5ZZKBKACTAV9WEVGEMMVRY"), { acknowledgedStale: false })).toEqual({
      decision: "start",
      warnings: [],
    });
  });
});
