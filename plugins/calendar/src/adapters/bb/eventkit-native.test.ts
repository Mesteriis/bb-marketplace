import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createEventKitHostBridge } from "./eventkit-host-bridge.js";
import { aggregateAgenda } from "../../core/agenda.js";

describe.skipIf(process.platform !== "darwin")("EventKit native helper", () => {
  it("serializes a synthetic unsaved event without null optional fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "eventkit-test-"));
    try {
      const binary = join(dir, "helper");
      execFileSync("swiftc", ["native/eventkit-helper.swift", "-o", binary], { env: { ...process.env, CLANG_MODULE_CACHE_PATH: join(dir, "modules") }, timeout: 60000 });
      const reply = JSON.parse(execFileSync(binary, ["--synthetic-serialization"], { encoding: "utf8" }));
      expect(reply).toMatchObject({ ok: true, id: "synthetic", result: { provider: "eventkit", title: "Synthetic", start: "1970-01-01T00:00:00Z", end: "1970-01-01T01:00:00Z" } });
      expect(Object.values(reply.result)).not.toContain(null);
      expect(reply.result).toMatchObject({ description: "Synthetic description", meetingId: "mtg_synthetic" });
      expect(reply.result).not.toHaveProperty("originalStart");
      const mac = reply.result;
      const googleCalendar = {source:"google" as const, accountId:"test", calendarId:"g", canRead:true, canWrite:true, name:"g"};
      const macCalendar = {source:"eventkit" as const, accountId:"mac", calendarId:mac.calendarId, canRead:true, canWrite:true, name:"m"};
      const google = {provider:"google" as const, accountId:"test", calendarId:"g", id:"g1", title:mac.title, start:mac.start, end:mac.end, allDay:false, iCalUID:mac.iCalUID};
      const agenda = aggregateAgenda([google, mac], [googleCalendar, macCalendar], [{left:googleCalendar, right:macCalendar}], {}, [], [], [googleCalendar, macCalendar]);
      expect(agenda.cards).toHaveLength(1);
      expect(agenda.cards[0].events).toHaveLength(2);
      expect(agenda.unmatched).toHaveLength(0);
      const draft = JSON.parse(execFileSync(binary, ["--synthetic-draft"], { encoding: "utf8" }));
      expect(draft.result).toMatchObject({ description: "Synthetic description" });
      expect(draft.result).not.toHaveProperty("meetingId");
      const occurrence = JSON.parse(execFileSync(binary, ["--synthetic-occurrence"], { encoding: "utf8" }));
      expect(occurrence.result).toEqual({ moved: true, wrong: false, single: false });
      for (const zone of ["UTC", "Europe/Madrid", "America/Los_Angeles"]) {
        const allDay = JSON.parse(execFileSync(binary, ["--synthetic-all-day"], { encoding: "utf8", env: { ...process.env, TZ: zone } }));
        expect(allDay.result).toMatchObject({ allDay: true, start: "1970-01-01", end: "1970-01-02", originalStart: "1970-01-01" });
      }
      const dates = JSON.parse(execFileSync(binary, ["--synthetic-dates"], { encoding: "utf8" }));
      expect(dates.result.fractional).toBeCloseTo(0.123, 6);
      expect(dates.result.offset).toBeCloseTo(0.123, 6);
      expect(dates.result).toMatchObject({ plain: 0, invalidRejected: true, reversedRejected: true, windows: [["2020-01-01T00:00:00Z", "2023-01-01T00:00:00Z"], ["2023-01-01T00:00:00Z", "2026-01-01T00:00:00Z"], ["2026-01-01T00:00:00Z", "2028-01-01T00:00:00Z"]], guestsRejected: true });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 90000);
  it("reports authorization without asking for access and disposes the helper", async () => {
    const bridge = createEventKitHostBridge({ helperPath: join(process.cwd(), "bin/eventkit-helper") });
    expect((await bridge.status()).authorization).toEqual(expect.any(Number));
    bridge.dispose();
    await expect(bridge.status()).rejects.toThrow("disposed");
  });
});
