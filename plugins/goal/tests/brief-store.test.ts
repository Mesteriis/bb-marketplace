import { expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { BriefStore } from "../src/adapters/bb/brief-store";
import { sample } from "./fixture";
it("serializes concurrent edits, preserves history across reload, isolates threads", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-goal" });
  try {
    const open = () => new BriefStore(bb.storage.database());
    const store = open();
    expect(store.save("A", 0, sample).revision).toBe(1);
    expect(
      store.save("A", 0, { ...sample, outcome: "other" }).brief.outcome,
    ).toBe("Первый результат");
    expect(
      store.save("A", 1, { ...sample, outcome: "Второй результат" }).revision,
    ).toBe(2);
    expect(() => open().save("A", 1, sample)).toThrow(/конфликт/i);
    expect(open().read("A", 1)?.brief.outcome).toBe("Первый результат");
    expect(open().read("A")?.brief.outcome).toBe("Второй результат");
    expect(open().read("B")).toBeNull();
    expect(() => store.save("B", 0, { ...sample, outcome: " " })).toThrow();
  } finally {
    await harness.lifecycle.dispose();
  }
});
