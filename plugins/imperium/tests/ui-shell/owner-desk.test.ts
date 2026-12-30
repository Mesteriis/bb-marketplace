// T1565: позднее чтение после закрытия окна не задевает окно, открытое следом (мутация в `desk.ts`, `finish`).
import { describe, expect, it } from "vitest";
import { createOwnerDesk, type Asked, type ReportState } from "../../src/ui/owner/desk.ts";

const asked = (name: string) => ({ command: { name, scope: { task: "t1" } }, nameOf: undefined }) as unknown as Asked;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("закрытое окно сверки", () => {
  it("его запоздалое чтение не снимает следующий вопрос", async () => {
    const desk = createOwnerDesk();
    let answered!: (state: ReportState) => void;
    const first = desk.checking(asked("task.accept"), () => new Promise<ReportState>((resolve) => (answered = resolve)));
    await tick();
    desk.answer(desk.state().asking!.id, null);
    expect(await first).toBe("cancelled");

    const next = desk.guard(asked("task.cancel"));
    const question = desk.state().asking!;
    answered("same");
    await tick();
    expect(desk.state().asking).toBe(question);
    desk.answer(question.id, "да");
    expect(await Promise.race([next, tick().then(() => "не дождались")])).toEqual({ ok: true });
  });
});
