// T1574: что Империум берёт из вопроса треда. Текст вопроса — данные: короткий, очищенный, без тела команды.
import { describe, expect, it } from "vitest";
import { waitingOf } from "./executor-attention.ts";

const asIs = <T>(value: T): T => value;
const ask = (payload: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id: "i1", status: "pending", createdAt: 1, payload, ...over });
const approval = (subject: Record<string, unknown>, reason: string | null, over: Record<string, unknown> = {}) => ask({ kind: "approval", subject, reason }, over);

describe("вопрос треда исполнителя", () => {
  it.each([
    ["command", "command"], ["file_change", "file_change"], ["permission_grant", "permission"], ["plan", "plan"], ["tool_use", "tool"],
  ])("разрешение %s — вид approval, предмет %s", (kind, subject) => {
    expect(waitingOf([approval({ kind }, "Нужен доступ")], asIs)).toStrictEqual({ count: 1, kind: "approval", subject, reason: "Нужен доступ" });
  });

  it("вопрос пользователю называет первый вопрос, форма — заголовок", () => {
    const question = ask({ kind: "user_question", questions: [{ prompt: "Какую ветку взять?" }, { prompt: "И тег?" }] });
    expect(waitingOf([question], asIs)).toStrictEqual({ count: 1, kind: "question", reason: "Какую ветку взять?" });
    for (const kind of ["plugin", "acme/request"]) {
      expect(waitingOf([ask({ kind, title: "Заполните форму", data: { token: "x" } })], asIs)).toStrictEqual({ count: 1, kind: "form", reason: "Заполните форму" });
    }
  });

  it("считаются только неотвеченные; первым — самый ранний", () => {
    const later = approval({ kind: "plan" }, "позже", { id: "i2", createdAt: 9 });
    const first = approval({ kind: "file_change" }, "раньше", { id: "i3", createdAt: 3 });
    const done = ["resolving", "resolved", "interrupted"].map((status, at) => approval({ kind: "command" }, "x", { id: `d${at}`, status }));
    expect(waitingOf([...done, later, first], asIs)).toStrictEqual({ count: 2, kind: "approval", subject: "file_change", reason: "раньше" });
    expect(waitingOf(done, asIs)).toBeUndefined();
    for (const broken of [undefined, null, "i1", {}, [null, 7]]) expect(waitingOf(broken, asIs)).toBeUndefined();
  });

  it("тело команды не показывается: причина, которая его повторяет, опущена", () => {
    const command = "curl https://example.test/upload -d @notes.txt";
    const seen = waitingOf([approval({ kind: "command", command }, `Разрешите ${command}`)], asIs);
    expect(seen).toStrictEqual({ count: 1, kind: "approval", subject: "command" });
  });

  it("причина — одна строка не длиннее 200 знаков, пустая опущена, очистка применена", () => {
    const long = waitingOf([approval({ kind: "plan" }, `Первая\n\n  вторая ${"а".repeat(400)}`)], asIs);
    expect(long?.reason).toHaveLength(200);
    expect(long?.reason?.startsWith("Первая вторая а")).toBe(true);
    expect(long?.reason?.endsWith("…")).toBe(true);
    expect(waitingOf([approval({ kind: "plan" }, "  \n ")], asIs)).not.toHaveProperty("reason");
    const hidden = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace("тайна-42", "[скрыто]")) as T;
    expect(waitingOf([approval({ kind: "plan" }, "пароль тайна-42")], hidden)?.reason).toBe("пароль [скрыто]");
  });
});
