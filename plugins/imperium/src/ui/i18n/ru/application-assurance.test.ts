// P3B-03: тексты уровней уверенности; T257 N-03. Строки переписаны литералами из карточки.
import { describe, expect, it } from "vitest";
import { APPLICATION_KEYS } from "../../../core/i18n/keys/application.ts";
import { PROOF_ERROR_CODES } from "../../../core/application/assurance/owner-proof.ts";
import { APPLICATION_RU } from "./application.ts";

describe("тексты application после P3B-03", () => {
  it("N-03: approval_required и claimed_closed_set", () => {
    expect(APPLICATION_RU["permission.reason.approval_required"]).toBe("Требуется подтверждение владельца");
    expect(APPLICATION_RU["permission.reason.claimed_closed_set"]).toBe(
      "Непроверенный агент может только читать, комментировать и предлагать, ставить на паузу и сообщать результат",
    );
  });
  it("D14, T1544: метка режима П — «не гарантировано» и почему простыми словами; режима Г — без обещаний сверх среды", () => {
    expect(APPLICATION_RU["assurance.level.advisory"]).toBe(
      "Подтверждение не гарантировано: программа, работающая от вашего имени на этом компьютере, может обойти его — перехватить фразу или подменить ключ в базе.",
    );
    expect(APPLICATION_RU["assurance.level.owner_secret"]).toBe("Подтверждение владельца защищено границей среды");
  });
  it("P3B-03d R-01: отказ канала восстановления — русская строка из карточки; ключ другой области остаётся", () => {
    expect(APPLICATION_RU["permission.reason.transport_not_allowed"]).toBe("Восстановление ключа владельца выполняется только в панели");
    expect(APPLICATION_RU["owner.reason.transport_not_allowed"]).toBe("Настройка ключа владельца выполняется только в панели");
  });
  it("M-07: error.transaction_aborted — исход неизвестен", () => {
    expect(APPLICATION_RU["error.transaction_aborted"]).toBe("Исход операции неизвестен: проверьте состояние и повторите");
  });
  it("R-14: у кодов неизвестного исхода есть строки", () => {
    expect(APPLICATION_RU["error.transaction_aborted"]).toBeTruthy();
    expect(APPLICATION_RU["error.stored_outcome_malformed"]).toBeTruthy();
  });
  it("у каждого кода отказа проверки OwnerProof есть ключ и непустая строка", () => {
    for (const code of PROOF_ERROR_CODES) {
      const key = `owner.reason.${code}`;
      expect((APPLICATION_KEYS as readonly string[]).includes(key), key).toBe(true);
      expect(APPLICATION_RU[key as keyof typeof APPLICATION_RU].trim(), key).not.toBe("");
    }
  });
});
