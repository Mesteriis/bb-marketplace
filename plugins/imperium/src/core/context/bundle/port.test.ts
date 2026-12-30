import { describe, expect, it } from "vitest";
import { contextPort } from "./port.ts";
import type { ItemInput } from "./items.ts";

// Тест от входа до результата через порт (ruling T1131 п. 2): сборка → смена контракта → допуск попытки.
const contract: ItemInput = {
  id: "c-req",
  kind: "contract",
  category: "rules",
  scope: "shared",
  author: "owner",
  access: "project",
  sizeBytes: 120,
  sourceUri: "contract://c-req",
  version: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
};

const brief: ItemInput = {
  id: "b1",
  kind: "brief",
  category: "task",
  scope: "p-alpha",
  author: "owner",
  access: "project",
  sizeBytes: 300,
  sourceUri: "brief://t1",
  version: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
};

describe("contextPort: сквозной путь через порт", () => {
  it("сборка пакета через порт даёт current и inline для пунктов в лимите", () => {
    const r = contextPort.buildBundle({ projectId: "p-alpha", taskId: "t1", contractRevId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", items: [contract, brief] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.state).toBe("current");
      expect(r.value.items.map((i) => [i.id, i.included])).toEqual([
        ["c-req", "inline"],
        ["b1", "inline"],
      ]);
      expect(r.value.inlineBytes).toBe(420);
    }
  });

  it("ошибка сборки проходит через порт без изменений", () => {
    const r = contextPort.buildBundle({
      projectId: "p-alpha",
      taskId: "t1",
      contractRevId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      items: [{ ...brief, version: "latest" }],
    });
    expect(r).toEqual({ ok: false, error: { code: "unversioned_reference", id: "b1" } });
  });

  // Сквозной случай: пункт контракта собран buildBundle; устаревание зависит от ULID его версии.
  const OLD = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const NEW = "01BX5ZZKBKACTAV9WEVGEMMVRY";
  const contractAt = (version: string): ItemInput => ({ ...contract, version });

  it("пакет с пунктом контракта прежней ревизии (ULID) помечается stale после смены на новую", () => {
    const built = contextPort.buildBundle({ projectId: "p-alpha", taskId: "t9", contractRevId: OLD, items: [contractAt(OLD)] });
    if (!built.ok) throw new Error("сборка должна пройти");
    const marked = contextPort.markStale([built.value], { contractId: "c-req", replacedRevIds: [OLD], toRevId: NEW });
    expect(marked.bundles[0]?.state).toBe("stale");
    expect(marked.staleTaskIds).toEqual(["t9"]);
  });

  it("пакет с пунктом контракта новой ревизии (ULID) не помечается stale", () => {
    const built = contextPort.buildBundle({ projectId: "p-alpha", taskId: "t9", contractRevId: NEW, items: [contractAt(NEW)] });
    if (!built.ok) throw new Error("сборка должна пройти");
    const marked = contextPort.markStale([built.value], { contractId: "c-req", replacedRevIds: [OLD], toRevId: NEW });
    expect(marked.bundles[0]?.state).toBe("current");
    expect(marked.staleTaskIds).toEqual([]);
  });

  it("смена контракта ULID-ревизии через порт помечает пакет stale, попытка блокируется без подтверждения", () => {
    const built = contextPort.buildBundle({ projectId: "p-alpha", taskId: "t1", contractRevId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", items: [contract, brief] });
    if (!built.ok) throw new Error("сборка должна пройти");
    const marked = contextPort.markStale([built.value], { contractId: "c-req", replacedRevIds: ["01ARZ3NDEKTSV4RRFFQ69G5FAV"], toRevId: "01BX5ZZKBKACTAV9WEVGEMMVRY" });
    expect(marked.staleTaskIds).toEqual(["t1"]);
    expect(marked.bundles[0]?.state).toBe("stale");
    expect(contextPort.evaluateAttemptStart(marked.bundles[0]!, { acknowledgedStale: false })).toEqual({
      decision: "blocked",
      code: "stale_bundle_unconfirmed",
    });
    expect(contextPort.evaluateAttemptStart(marked.bundles[0]!, { acknowledgedStale: true })).toEqual({
      decision: "start",
      warnings: ["stale_bundle"],
    });
  });
});
