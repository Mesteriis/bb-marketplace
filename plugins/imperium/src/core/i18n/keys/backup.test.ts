// P8-02 (T075): область i18n `backup`. Литерал ключей и размера переписан вручную, не импортом из агрегатора.
import { describe, expect, it } from "vitest";
import { BACKUP_KEYS } from "./backup.ts";

const LITERAL = [
  "backup.banner.never", "backup.banner.stale", "backup.banner.action",
  "backup.settings.title", "backup.settings.last", "backup.settings.empty", "backup.settings.make",
  "backup.settings.restore", "backup.settings.pick", "backup.settings.made", "backup.settings.restored",
  "backup.settings.incompatible", "backup.settings.damaged", "backup.settings.unavailable",
  "backup.transfer.export", "backup.transfer.target", "backup.transfer.download", "backup.transfer.project", "backup.transfer.unavailable",
  "backup.history.import", "backup.history.title", "backup.history.mark", "backup.history.new",
  "backup.history.live", "backup.history.present", "backup.history.conflict", "backup.history.preview",
  "backup.history.counts", "backup.history.more", "backup.history.apply", "backup.history.delete", "backup.history.confirm_delete",
  "backup.history.added", "backup.history.unavailable", "backup.history.cards", "backup.history.requirements",
  "backup.history.plan", "backup.history.decisions", "backup.history.checks", "backup.history.files",
  "backup.history.hash_missing", "backup.history.journal", "backup.history.versions",
  "backup.transfer.preview",
  "backup.transfer.contents",
  "backup.transfer.texts",
  "backup.transfer.previous",
];

describe("область backup", () => {
  it("ключи равны литералу", () => {
    expect([...BACKUP_KEYS]).toEqual(LITERAL);
  });
  it("размер области — 47, повторов нет", () => {
    expect(BACKUP_KEYS.length).toBe(47);
    expect(new Set(BACKUP_KEYS).size).toBe(47);
  });
  it("ключи баннера, которые отдаёт ядро, входят в область", () => {
    expect(BACKUP_KEYS).toContain("backup.banner.never");
    expect(BACKUP_KEYS).toContain("backup.banner.stale");
  });
});
