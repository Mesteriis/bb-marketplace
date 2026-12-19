// P8-02 (T075): область i18n `backup`. Литерал ключей и размера переписан вручную, не импортом из агрегатора.
import { describe, expect, it } from "vitest";
import { BACKUP_KEYS } from "./backup.ts";

const LITERAL = ["backup.banner.never", "backup.banner.stale", "backup.banner.action"];

describe("область backup", () => {
  it("ключи равны литералу", () => {
    expect([...BACKUP_KEYS]).toEqual(LITERAL);
  });
  it("размер области — 3, повторов нет", () => {
    expect(BACKUP_KEYS.length).toBe(3);
    expect(new Set(BACKUP_KEYS).size).toBe(3);
  });
  it("ключи баннера, которые отдаёт ядро, входят в область", () => {
    expect(BACKUP_KEYS).toContain("backup.banner.never");
    expect(BACKUP_KEYS).toContain("backup.banner.stale");
  });
});
