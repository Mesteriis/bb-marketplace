// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ChangeDecision } from "../../src/ui/pipeline/change-decision.tsx";
import type { Snapshot } from "../../src/ui/pipeline/port.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);

it("переключает полные сравнения и подтверждает только выбранный вариант", async () => {
  const view = (title: string) => ({
    v: 1, kind: "requirements", changes: [{ before: null, after: { id: "R1", title, check: "Войти", expected: title } }],
    scenarios: [], forecast: { status: "unknown", reason: "no_plan" },
  });
  const previewHash = "a".repeat(64);
  const data = { run: { runId: "run" }, cards: [], now: 1, changes: [{
    runId: "run", id: "change", rev: 2, state: "awaiting_decision", impact: { text: "Общий архив", proposal: {
      v: 2, kind: "alternatives", questionId: "q", previewHash, fingerprint: "stamp", reasonKind: "access",
      affectedR: ["R1"], recommendation: "mine", why: "не раскрываем старые документы",
      alternatives: [
        { id: "mine", label: "Вижу только я", consequence: "Личный архив", preview: view("Скрытый архив") },
        { id: "team", label: "Видит вся команда", consequence: "Общий архив", preview: view("Доступ команде") },
      ],
    } },
  }] } as unknown as Snapshot;
  const send = vi.fn(async () => true);
  const { host } = mount(<ChangeDecision controls={{ data, busy: false, send }} />);
  expect(host.textContent).toContain("Скрытый архив");
  expect(host.textContent).not.toContain("Доступ команде");
  const button = () => Array.from(host.querySelectorAll("button")).find((item) => item.textContent === "Применить выбранное")!;
  expect(button().disabled).toBe(true);
  await click(host.querySelector<HTMLInputElement>('input[value="team"]'));
  expect(host.textContent).toContain("Доступ команде");
  await click(button());
  expect(send).toHaveBeenCalledExactlyOnceWith({
    name: "change.decide", scope: { campaign: "run" }, expectedRev: 2,
    payload: { id: "change", previewHash, optionId: "apply", alternativeId: "team" },
  });
});
