import { expect, it, vi } from "vitest";
import { reviewAlternatives } from "./pipeline-change-alternatives.ts";

const item = (title: string, reason: string) => ({
  requirements: [{ kind: "edit" as const, id: "R1", title, check: "Войти", expected: title, reason }],
  positions: [], scenarios: [], interfaces: [],
});

it("отклоняет затронутый номер, которого нет ни в редакции, ни в поправках", async () => {
  const compared = vi.fn(async () => ({ ok: true as const, proposal: form("Личный") }))
    .mockResolvedValueOnce({ ok: true, proposal: form("Личный") })
    .mockResolvedValueOnce({ ok: true, proposal: form("Командный") });
  expect(await reviewAlternatives({ ...choice, affectedR: ["R1", "R999"] }, compared))
    .toEqual({ ok: false, code: "invalid_proposal" });
});
const choice = {
  disposition: "choice" as const, reasonKind: "access" as const, affectedR: ["R1"],
  recommendation: "mine", why: "не раскрываем старые документы",
  alternatives: [
    { id: "mine", label: "Вижу только я", consequence: "Личный архив", proposal: item("Личный", "Ограничить доступ") },
    { id: "team", label: "Видит вся команда", consequence: "Общий архив", proposal: item("Командный", "Дать доступ") },
  ],
};
const form = (title: string) => ({ v: 1, kind: "requirements", previewHash: "a".repeat(64), changes: [],
  requirements: [{ id: "R1", title, check: "Войти", expected: title }],
});

it("рассчитывает каждое сравнение и отклоняет разные объяснения одного результата", async () => {
  const compared = vi.fn(async () => ({ ok: true as const, proposal: form("Личный") }))
    .mockResolvedValueOnce({ ok: true, proposal: form("Личный") })
    .mockResolvedValueOnce({ ok: true, proposal: form("Командный") });
  expect(await reviewAlternatives(choice, compared)).toMatchObject({ ok: true, proposal: {
    alternatives: [{ id: "mine", preview: { requirements: [{ title: "Личный" }] } },
      { id: "team", preview: { requirements: [{ title: "Командный" }] } }],
  } });
  expect(compared.mock.calls).toHaveLength(2);
  expect(await reviewAlternatives(choice, compared)).toEqual({ ok: false, code: "invalid_proposal" });
});

it("отклоняет всю развилку, когда второй вариант не прошёл проверку команд", async () => {
  const compared = vi.fn<() => Promise<{ ok: true; proposal: ReturnType<typeof form> } | { ok: false; code: string }>>()
    .mockResolvedValueOnce({ ok: true, proposal: form("Личный") })
    .mockResolvedValueOnce({ ok: false, code: "meaningful_checks_required archive" });
  expect(await reviewAlternatives(choice, compared)).toEqual({ ok: false, code: "meaningful_checks_required archive" });
  expect(compared.mock.calls).toHaveLength(2);
});
