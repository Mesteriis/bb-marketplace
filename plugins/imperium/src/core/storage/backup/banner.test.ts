// P8-02, проверка (5): баннер «нет свежей копии» (ADR-0002 §4: порог 24 часа при активных кампаниях).
import { describe, expect, it } from "vitest";
import { backupBanner } from "./banner.ts";

const H = 3_600_000;
const NOW = 1_800_000_000_000;

describe("backupBanner", () => {
  it("копия старше 24 часов при активных кампаниях → баннер stale с возрастом в мс", () => {
    expect(backupBanner({ lastVerifiedAt: NOW - 25 * H, now: NOW, activeCampaigns: 2, backupRequired: false })).toEqual({
      visible: true, reason: "stale", key: "backup.banner.stale", ageMs: 25 * H,
    });
  });
  it("граница: ровно 24 часа — баннера нет; 24 часа и 1 мс — есть", () => {
    expect(backupBanner({ lastVerifiedAt: NOW - 24 * H, now: NOW, activeCampaigns: 1, backupRequired: false })).toEqual({ visible: false });
    expect(backupBanner({ lastVerifiedAt: NOW - 24 * H - 1, now: NOW, activeCampaigns: 1, backupRequired: false }).visible).toBe(true);
  });
  it("копии не было при активных кампаниях → never, возраста нет", () => {
    expect(backupBanner({ lastVerifiedAt: null, now: NOW, activeCampaigns: 1, backupRequired: false })).toEqual({
      visible: true, reason: "never", key: "backup.banner.never", ageMs: null,
    });
  });
  it("кампаний нет и копия не требуется — баннера нет, даже без копии", () => {
    expect(backupBanner({ lastVerifiedAt: null, now: NOW, activeCampaigns: 0, backupRequired: false })).toEqual({ visible: false });
  });
  it("безопасный режим backup_required показывает баннер и без кампаний", () => {
    expect(backupBanner({ lastVerifiedAt: NOW - 50 * H, now: NOW, activeCampaigns: 0, backupRequired: true })).toEqual({
      visible: true, reason: "stale", key: "backup.banner.stale", ageMs: 50 * H,
    });
  });
  it("время копии в будущем — копия считается недостоверной: баннер, возраст не отрицательный", () => {
    expect(backupBanner({ lastVerifiedAt: NOW + 5, now: NOW, activeCampaigns: 1, backupRequired: false })).toEqual({
      visible: true, reason: "stale", key: "backup.banner.stale", ageMs: 0,
    });
  });
  it("свежая копия — баннера нет", () => {
    expect(backupBanner({ lastVerifiedAt: NOW - H, now: NOW, activeCampaigns: 5, backupRequired: true })).toEqual({ visible: false });
  });
});
