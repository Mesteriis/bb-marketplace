import { it, expect, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { Decisions } from "../src/adapters/bb/decisions";
import { BriefStore } from "../src/adapters/bb/brief-store";
import { sample } from "./fixture";
it("holds an exact edition, ignores stale replies, cancels and deduplicates unverified feedback", async () => {
  const { bb, harness } = createFakePluginHost();
  try {
    const db = bb.storage.database();
    const store = new BriefStore(db);
    let resolve!: (s: "submitted" | "cancelled") => void;
    const promise = new Promise<"submitted" | "cancelled">((r) => {
      resolve = r;
    });
    const ask = vi.fn(() => promise);
    const decisions = new Decisions(db, store);
    store.save("A", 0, sample);
    const opening = decisions.present("A", 1, ask);
    await decisions.present("A", 1, ask);
    expect(ask).toHaveBeenCalledTimes(1);
    store.save("A", 1, sample);
    resolve("submitted");
    await opening;
    expect(decisions.get("A", 1)).toBe("stale");
    await decisions.present("A", 2, async () => "cancelled");
    expect(decisions.get("A", 2)).toBe("cancelled");
    await decisions.present("A", 2, async () => "submitted");
    await decisions.present("A", 2, async () => {
      throw new Error("duplicate form");
    });
    expect(decisions.get("A", 2)).toBe("unverified");
  } finally {
    await harness.lifecycle.dispose();
  }
});
