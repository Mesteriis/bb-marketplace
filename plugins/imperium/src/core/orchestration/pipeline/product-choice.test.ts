import { describe, expect, it } from "vitest";
import { parseProductChoices, selectedPatches, satisfiesPatches } from "./product-choice.ts";
import { parseRequirements } from "./requirements.ts";
import * as duties from "./role-duties.ts";

const archive = "## Требования\n### R1 Общий архив\nПроверка — открыть архив\nОжидается — архив открывается\n";
const choice = {
  reasonKind: "access",
  affectedR: ["R1"],
  alternatives: [
    { id: "mine", label: "Вижу только я", consequence: "Старые документы остаются личными",
      patch: [{ id: "R1", title: "Вижу только я", check: "Войти как участник команды", expected: "Архив не виден" }] },
    { id: "team", label: "Видит вся команда", consequence: "Команда видит старые документы",
      patch: [{ id: "R1", title: "Видит вся команда", check: "Войти как участник команды", expected: "Архив виден" }] },
  ],
  recommendation: "mine",
  why: "не раскрываем старые документы",
};
export const form = (groups: unknown[]) => "\n## Существенный выбор\n```json\n" + JSON.stringify(groups) + "\n```\n";

describe("существенная развилка в файле требований", () => {
  it.each(["Порядок полей", "Архив — только лично мне"])("читает файл без раздела выбора: %s", (title) => {
    expect(parseProductChoices("## Требования\n### R1 " + title)).toEqual({ kind: "none" });
  });

  it("читает допущения отдельным разделом до следующего заголовка", () => {
    expect(parseRequirements(archive + "\n## Что решил сам\n- Сохранил порядок полей\n\n## Прочее\nНе входит в допущения"))
      .toMatchObject({ ok: true, assumptions: ["- Сохранил порядок полей"] });
  });

  it("номер требования числом, строкой и с буквой значит одно и то же, уровень доказательства принимается", () => {
    const patch = (id: unknown, expected: string) => [{ id, title: "Запуск без базы", check: "Остановить базу и открыть адрес", expected, level: "окно" }];
    const read = parseProductChoices(archive + "\n## Существенный выбор\n\nЗаявка просит два несовместимых поведения.\n\n```json\n" + JSON.stringify([{ ...choice, affectedR: [2],
      alternatives: [{ ...choice.alternatives[0], patch: patch(2, "Порт закрыт") }, { ...choice.alternatives[1], patch: patch("2", "Видна причина") }] }], null, 2)
      + "\n```\n\n## Что не входит\n");
    expect(read).toMatchObject({ kind: "choice", groups: [{ affectedR: ["R2"], alternatives: [
      { patch: [{ id: "R2", expected: "Порт закрыт", level: "окно" }] }, { patch: [{ id: "R2", expected: "Видна причина", level: "окно" }] }] }] });
    if (read.kind !== "choice") throw new Error("Выбор не прочитан");
    const picked = selectedPatches(read.groups, ["team"])!;
    const written = (level: string) => archive + `### R2 Запуск без базы\nПроверка — Остановить базу и открыть адрес\nОжидается — Видна причина\nДоказательство — ${level}\n`;
    expect([satisfiesPatches(written("окно"), picked), satisfiesPatches(written("тест"), picked)]).toEqual([true, false]);
  });

  it.each([
    [{ affectedR: ["R9"] }, "affectedR называет R9: нет ни в требованиях, ни в поправках"],
    [{ affectedR: ["девять"] }, "[1].affectedR[1] — номер вида R9"],
    [{ recommendation: "never" }, "recommendation «never» не совпадает ни с одним id варианта"],
    [{ reasonKind: "cache" }, "[1].reasonKind — допустимо access, deletion, cost, scenario"],
    [{ note: "лишнее" }, "[1] — лишние поля note"],
    [{ alternatives: [choice.alternatives[0], { ...choice.alternatives[1], patch: [{ id: "R1", title: "Архив", check: "Войти", expected: "я".repeat(1501) }] }] },
      "[1].alternatives[2].patch[1].expected — больше 1500"],
    [{ alternatives: [choice.alternatives[0], { ...choice.alternatives[1], patch: [{ id: "R3", title: "Архив", check: "Войти", expected: "Виден" }] }] },
      "вариант team: R3 нет в affectedR"],
  ])("называет точное место ошибки %#", (bad, detail) => {
    expect(parseProductChoices(archive + form([{ ...choice, ...bad }]))).toEqual({ kind: "invalid", detail });
  });

  it("два блока и битый JSON названы словами", () => {
    expect(parseProductChoices(archive + form([choice]) + "\n```json\n[]\n```\n")).toEqual({ kind: "invalid", detail: "нужен ровно один блок json, найдено 2" });
    expect(parseProductChoices(archive + "\n## Существенный выбор\n```json\n[{]\n```\n")).toMatchObject({ kind: "invalid", detail: expect.stringContaining("блок json не разбирается") });
  });

  it("отклоняет вариант, который оставит раздел требований пустым", () => {
    expect(parseProductChoices(archive + form([{ ...choice, alternatives: [
      choice.alternatives[0], { ...choice.alternatives[1], patch: [{ id: "R1", kind: "remove" }] },
    ] }]))).toMatchObject({ kind: "invalid" });
  });

  it("в поручениях аналитика и проверяющего явно учитывается уже данное решение владельца", () => {
    expect(duties.REQUIREMENTS_FORMAT).toContain("Не спрашивай о том, что владелец уже решил в тексте заявки.");
    expect(Reflect.get(duties, "REQUIREMENTS_REVIEW_RULES")).toContain("Проверь, что аналитик не спрашивает о том, что владелец уже решил в тексте заявки.");
  });

  it("предлагает два осмысленных исхода и проверяет выбранную поправку по T1", () => {
    const read = parseProductChoices(archive + form([choice]));
    expect(read).toEqual({ kind: "choice", groups: [choice] });
    if (read.kind !== "choice") throw new Error("Выбор не прочитан");
    expect(selectedPatches(read.groups, ["other"])).toBeUndefined();
    const patch = selectedPatches(read.groups, ["team"])!;
    expect(patch).toEqual([{ id: "R1", title: "Видит вся команда", check: "Войти как участник команды", expected: "Архив виден" }]);
    expect(satisfiesPatches(archive, patch)).toBe(false);
    expect(satisfiesPatches("## Требования\n### R1 Видит вся команда\nПроверка — Войти как участник команды\nОжидается — Архив виден\n", patch)).toBe(true);
  });

  it.each([
    { affectedR: ["R9"] },
    { recommendation: "never" },
    { reasonKind: "cache" },
    { alternatives: [choice.alternatives[0], { ...choice.alternatives[1], consequence: choice.alternatives[0]!.consequence }] },
    { alternatives: [choice.alternatives[0], { ...choice.alternatives[1], patch: choice.alternatives[0]!.patch }] },
  ])("возвращает негодное предложение до показа", (bad) => {
    expect(parseProductChoices(archive + form([{ ...choice, ...bad }]))).toMatchObject({ kind: "invalid" });
  });

  it("собирает независимые развилки в одну форму и требует выбор в каждой", () => {
    const extra = { ...choice, reasonKind: "cost", affectedR: ["R2"],
      alternatives: choice.alternatives.map((option) => ({ ...option, patch: option.patch.map((entry) => ({ ...entry, id: "R2" })) })) };
    const read = parseProductChoices(archive + "### R2 Хранение\n" + form([choice, extra]));
    expect(read).toMatchObject({ kind: "choice", groups: [{ affectedR: ["R1"] }, { affectedR: ["R2"] }] });
    if (read.kind !== "choice") throw new Error("Группы не прочитаны");
    expect(selectedPatches(read.groups, ["mine"])).toBeUndefined();
    expect(selectedPatches(read.groups, ["mine","team"])?.map((patch) => [patch.id, "title" in patch ? patch.title : null]))
      .toEqual([["R1", "Вижу только я"], ["R2", "Видит вся команда"]]);
  });
});
