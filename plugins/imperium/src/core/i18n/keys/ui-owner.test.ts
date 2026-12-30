import { describe, expect, it } from "vitest";
import { UI_OWNER_KEYS } from "./ui-owner.ts";

// Литерал переписан вручную по карточке T1558: вопрос перед командой, окно Mac, отказы; не читается из проверяемого файла.
const KEYS_LITERAL = [
  "owner.confirm.title", "owner.confirm.yes", "owner.phrase.label", "owner.phrase.wrong",
  "owner.touchid.waiting", "owner.touchid.cancel", "owner.busy", "owner.presence.not_mac", "owner.presence.no_device",
  "owner.presence.no_program", "owner.presence.failed", "owner.error.check_failed", "owner.error.no_reply",
  "owner.refused.kdf_params_weak", "owner.refused.context_incomplete", "owner.refused.unreachable", "owner.stale.unasked",
];

describe("i18n area ui-owner (owner P4-01b)", () => {
  it("ключи равны литералу", () => {
    expect([...UI_OWNER_KEYS]).toStrictEqual(KEYS_LITERAL);
  });
  it("размер области — 17, повторов нет, все под owner.", () => {
    expect(UI_OWNER_KEYS.length).toBe(17);
    expect(new Set(UI_OWNER_KEYS).size).toBe(17);
    expect(UI_OWNER_KEYS.filter((key) => !key.startsWith("owner."))).toStrictEqual([]);
  });
});
