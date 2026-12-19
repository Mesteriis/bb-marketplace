// P8-02, проверка (5) и расписание (ADR-0002 §4): давность копии, порог 24 часа (ПТУ-9), копия перед обновлением.
import { describe, expect, it } from "vitest";
import { createTestStorage } from "../../../../tests/support/sqlite-port.ts";
import { backupDue, backupNeededBeforeStart, DEFAULT_BACKUP_THRESHOLD_MS, isBackupFresh, readBackupStatus } from "./schedule.ts";

const H = 3_600_000;
const NOW = 1_800_000_000_000;

describe("порог давности", () => {
  it("по умолчанию 24 часа = 86 400 000 мс (ПТУ-9)", () => {
    expect(DEFAULT_BACKUP_THRESHOLD_MS).toBe(86_400_000);
  });
  it("граница: ровно 24 часа — свежая, на миллисекунду больше — нет", () => {
    expect(isBackupFresh({ lastVerifiedAt: NOW - 24 * H, now: NOW })).toBe(true);
    expect(isBackupFresh({ lastVerifiedAt: NOW - 24 * H - 1, now: NOW })).toBe(false);
    expect(isBackupFresh({ lastVerifiedAt: NOW, now: NOW })).toBe(true);
  });
  it("копии не было — не свежая; время копии в будущем (сбой часов) — не свежая", () => {
    expect(isBackupFresh({ lastVerifiedAt: null, now: NOW })).toBe(false);
    expect(isBackupFresh({ lastVerifiedAt: NOW + 1, now: NOW })).toBe(false);
  });
  it("порог задаётся настройкой", () => {
    expect(isBackupFresh({ lastVerifiedAt: NOW - 2 * H, now: NOW, thresholdMs: H })).toBe(false);
    expect(isBackupFresh({ lastVerifiedAt: NOW - H, now: NOW, thresholdMs: H })).toBe(true);
  });
});

describe("расписание: ежедневно, пока есть активные кампании", () => {
  it("кампаний нет — копия по расписанию не нужна", () => {
    expect(backupDue({ lastVerifiedAt: null, now: NOW, activeCampaigns: 0 })).toBe(false);
    expect(backupDue({ lastVerifiedAt: NOW - 48 * H, now: NOW, activeCampaigns: 0 })).toBe(false);
  });
  it("есть кампании, копия старше суток или её не было — нужна; свежая — нет", () => {
    expect(backupDue({ lastVerifiedAt: null, now: NOW, activeCampaigns: 1 })).toBe(true);
    expect(backupDue({ lastVerifiedAt: NOW - 24 * H - 1, now: NOW, activeCampaigns: 3 })).toBe(true);
    expect(backupDue({ lastVerifiedAt: NOW - 24 * H, now: NOW, activeCampaigns: 3 })).toBe(false);
  });
});

describe("копия перед обновлением плагина (проверка версии схемы при старте)", () => {
  it("код знает версию новее базы и копия не свежая → нужна", () => {
    expect(backupNeededBeforeStart({ storedSchemaVersion: 1, knownSchemaVersion: 2, lastVerifiedAt: NOW - 25 * H, now: NOW })).toBe(true);
    expect(backupNeededBeforeStart({ storedSchemaVersion: 1, knownSchemaVersion: 2, lastVerifiedAt: null, now: NOW })).toBe(true);
  });
  it("копия свежая, версии равны, пустая база (0) — не нужна", () => {
    expect(backupNeededBeforeStart({ storedSchemaVersion: 1, knownSchemaVersion: 2, lastVerifiedAt: NOW - H, now: NOW })).toBe(false);
    expect(backupNeededBeforeStart({ storedSchemaVersion: 2, knownSchemaVersion: 2, lastVerifiedAt: null, now: NOW })).toBe(false);
    expect(backupNeededBeforeStart({ storedSchemaVersion: 0, knownSchemaVersion: 2, lastVerifiedAt: null, now: NOW })).toBe(false);
  });
  it("база новее кода (понижение программы) копию не требует: это безопасный режим, не обновление", () => {
    expect(backupNeededBeforeStart({ storedSchemaVersion: 3, knownSchemaVersion: 2, lastVerifiedAt: null, now: NOW })).toBe(false);
  });
});

describe("readBackupStatus: чтение записи о копии из meta", () => {
  it("нет записей — всё null", () => {
    const s = createTestStorage();
    s.port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    expect(readBackupStatus(s.port)).toEqual({ lastVerifiedAt: null, lastFile: null, verifiedForVersion: null });
    s.close();
  });
  it("записи читаются; нечисловое время — как «копии не было» (fail-closed)", () => {
    const s = createTestStorage();
    s.port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    s.port.run("INSERT INTO meta VALUES ('backup_last_verified_at', '1800000000000'), ('backup_last_file', 'f.db'), ('backup_verified_for_version', '2')");
    expect(readBackupStatus(s.port)).toEqual({ lastVerifiedAt: 1_800_000_000_000, lastFile: "f.db", verifiedForVersion: 2 });
    s.port.run("UPDATE meta SET value = 'вчера' WHERE key = 'backup_last_verified_at'");
    expect(readBackupStatus(s.port).lastVerifiedAt).toBeNull();
    s.close();
  });
  it("таблицы meta нет (пустая база) — всё null без исключения", () => {
    const s = createTestStorage();
    expect(readBackupStatus(s.port)).toEqual({ lastVerifiedAt: null, lastFile: null, verifiedForVersion: null });
    s.close();
  });
});
