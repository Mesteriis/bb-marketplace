// P6A-02: чистые случаи загрузчика с подменой данных. Ожидания — литералы из карточки; файлы здесь не читаются.
import { describe, expect, it } from "vitest";
import { TEMPLATE_ERROR_CODES, loadOrganizationTemplates } from "./templates.ts";

type Raw = Record<string, unknown>;
type Input = Parameters<typeof loadOrganizationTemplates>[0];

const DEBUG = () => ({ name: "debugging", source: { kind: "imperium_bundled" } });

const REFS = () => ({ assignment: "assignment", result: "result", handoff: "handoff", report: "report", review: "review" });
const row = (id: string, name: string, member = id): Raw => ({ id, name, members: [member], language: "ru-RU", templates: REFS() });
const rows = (): Raw[] => [
  row("hq", "Штаб"),
  row("administratum", "Аналитики"),
  row("free_traders", "Исследователи"),
  row("mechanicus", "Инженеры"),
  row("inquisition", "Качество"),
  row("commissariat", "Процесс"),
  row("munitorum", "Ресурсы и поставка"),
  row("assassinorum", "Точечное устранение дефектов", "assassinorum-specialist"),
];
const assassinorum = (): Raw => ({
  slug: "assassinorum-specialist",
  department: "assassinorum",
  kind: "assassin_specialist",
  skills: { mandatory: [DEBUG()] },
  mcp: { grants: [] },
});
/** Словарь «ссылка → разобранный файл текста» (`{ text }`), как его отдаёт вызывающий. */
const texts = (): Raw => ({
  assignment: { text: "Поручение" },
  result: { text: "Результат работы" },
  handoff: { text: "Передача" },
  report: { text: "Отчёт" },
  review: { text: "Проверка" },
});
const TEXTS = { assignment: "Поручение", result: "Результат работы", handoff: "Передача", report: "Отчёт", review: "Проверка" };
const MODEL = { any: "политика вызывающего" };

const load = (over: Raw = {}) =>
  loadOrganizationTemplates({ departments: rows(), assassinorum: assassinorum(), texts: texts(), model: MODEL, ...over } as Input);
const failed = (code: string) => ({ ok: false, code });

/** Набор, где строка `index` изменена функцией; остальные семь верны. */
const withRow = (index: number, change: (r: Raw) => void): Raw => {
  const list = rows();
  change(list[index] as Raw);
  return { departments: list };
};
const withAssassinorum = (change: (a: Raw) => void): Raw => {
  const data = assassinorum();
  change(data);
  return { assassinorum: data };
};
const without = (key: string) => (target: Raw) => void delete target[key];
const put = (key: string, value: unknown) => (target: Raw) => void (target[key] = value);

const IDS = ["hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum-specialist"];

describe("templates: сквозной литерал (строка 7)", () => {
  it("перечень кодов отказа закрыт: шесть", () => {
    expect([...TEMPLATE_ERROR_CODES]).toEqual([
      "invalid_structure", "forbidden_field", "department_set_mismatch", "language_not_ru", "template_missing", "assassinorum_mismatch",
    ]);
  });

  it("восемь профилей в порядке входа, у каждого все пять текстов и политика вызывающего без изменений", () => {
    const r = load();
    if (!r.ok) throw new Error(r.code);
    const { profiles, departments, texts: byRef } = r.value;
    expect(profiles.map((p) => p.id)).toEqual(IDS);
    for (const p of profiles) {
      expect(p.model).toBe(MODEL);
      expect([p.templates.assignment, p.templates.result, p.templates.handoff, p.templates.report, p.templates.review].map((ref) => byRef[ref as string])).toEqual([
        "Поручение", "Результат работы", "Передача", "Отчёт", "Проверка",
      ]);
    }
    expect(profiles[3]).toEqual({ id: "mechanicus", department: "mechanicus", name: "Инженеры", language: "ru-RU", templates: REFS(), model: MODEL });
    expect(profiles[7]).toEqual({
      id: "assassinorum-specialist", department: "assassinorum", name: "Точечное устранение дефектов", language: "ru-RU", templates: REFS(), model: MODEL,
    });
    expect(departments).toEqual(rows());
    expect(r.value.assassinorum).toEqual(assassinorum());
    expect(byRef).toEqual(TEXTS);
  });

  it("переименование mechanicus в «Кузня» меняет только название", () => {
    const before = load();
    const after = load(withRow(3, put("name", "Кузня")));
    if (!before.ok || !after.ok) throw new Error("not loaded");
    expect(after.value.profiles.map((p) => p.id)).toEqual(IDS);
    for (const p of after.value.profiles) expect(p.model).toBe(MODEL);
    expect(after.value.profiles[3]).toEqual({ ...before.value.profiles[3], name: "Кузня" });
    expect(after.value.profiles.filter((_, i) => i !== 3)).toEqual(before.value.profiles.filter((_, i) => i !== 3));
  });

  it("состав настраивается: другой members[0] с тем же slug принимается и становится идентификатором профиля", () => {
    const list = rows();
    (list[7] as Raw).members = ["cleaner", "assassinorum-specialist"];
    const r = load({ departments: list, assassinorum: { ...assassinorum(), slug: "cleaner" } });
    expect(r.ok && r.value.profiles[7]?.id).toBe("cleaner");
  });

  it("входные данные не меняются", () => {
    const input = { departments: rows(), assassinorum: assassinorum(), texts: texts(), model: { ...MODEL } };
    const copy = structuredClone(input);
    expect(loadOrganizationTemplates(input).ok).toBe(true);
    expect(input).toEqual(copy);
  });
});

describe("templates: строка 1 — invalid_structure", () => {
  const CASES: [string, Raw][] = [
    ["пустой список", { departments: [] }],
    ["не список: объект", { departments: {} }],
    ["не список: null", { departments: null }],
    ["строка набора не объект: null", { departments: [...rows().slice(0, 7), null] }],
    ["строка набора не объект: список", { departments: [...rows().slice(0, 7), []] }],
    ...["id", "name", "members", "language", "templates"].map((key): [string, Raw] => [`у строки нет поля ${key}`, withRow(0, without(key))]),
    ["id не строка", withRow(0, put("id", 1))],
    ["name пуст", withRow(0, put("name", ""))],
    ["name из пробелов", withRow(0, put("name", "  "))],
    ["name не строка", withRow(0, put("name", 5))],
    ["members пуст", withRow(0, put("members", []))],
    ["members с повтором", withRow(0, put("members", ["hq", "hq"]))],
    ["members не список", withRow(0, put("members", "hq"))],
    ["members с пустым идентификатором", withRow(0, put("members", [""]))],
    ["language не строка", withRow(0, put("language", ["ru-RU"]))],
    ["templates не объект: строка", withRow(0, put("templates", "assignment"))],
    ["templates не объект: список", withRow(0, put("templates", []))],
    ["ссылка не строка", withRow(0, put("templates", { ...REFS(), result: 7 }))],
    ["данные Ассасинорум: null", { assassinorum: null }],
    ["данные Ассасинорум: список", { assassinorum: [] }],
    ["slug не строка", withAssassinorum(put("slug", 1))],
    ["skills не объект", withAssassinorum(put("skills", []))],
    ["skills.mandatory не список", withAssassinorum(put("skills", { mandatory: DEBUG() }))],
    ["элемент mandatory строкой", withAssassinorum(put("skills", { mandatory: ["imperium_bundled:debugging"] }))],
    ["элемент mandatory null", withAssassinorum(put("skills", { mandatory: [null] }))],
    ["name не строка", withAssassinorum(put("skills", { mandatory: [{ ...DEBUG(), name: 1 }] }))],
    ["source не объект", withAssassinorum(put("skills", { mandatory: [{ name: "debugging", source: "imperium_bundled" }] }))],
    ["source.kind не строка", withAssassinorum(put("skills", { mandatory: [{ name: "debugging", source: { kind: 1 } }] }))],
    ["mcp не объект", withAssassinorum(put("mcp", "none"))],
    ["mcp.grants не список", withAssassinorum(put("mcp", { grants: {} }))],
  ];
  it.each(CASES)("%s", (_name, over) => {
    expect(load(over)).toEqual(failed("invalid_structure"));
  });
});

describe("templates: строка 2 — forbidden_field", () => {
  const CASES: [string, Raw][] = [
    ["строка с permissions", withRow(0, put("permissions", ["task.view"]))],
    ["строка с model", withRow(0, put("model", { model_id: "x" }))],
    ["строка с лишним description", withRow(5, put("description", "x"))],
    ["строка с ключом __proto__", { departments: [JSON.parse('{"id":"hq","name":"Штаб","members":["hq"],"language":"ru-RU","templates":{},"__proto__":1}'), ...rows().slice(1)] }],
    ["шестая ссылка в templates", withRow(0, put("templates", { ...REFS(), extra: "review" }))],
    ["Ассасинорум с model", withAssassinorum(put("model", { model_id: "x" }))],
    ["Ассасинорум с permissions", withAssassinorum(put("permissions", []))],
    ["Ассасинорум с authority", withAssassinorum(put("authority", {}))],
    ["Ассасинорум с write_scope", withAssassinorum(put("write_scope", ["src"]))],
    ["Ассасинорум: skills.on_request", withAssassinorum(put("skills", { mandatory: [DEBUG()], on_request: [] }))],
    ["элемент mandatory с лишним version", withAssassinorum(put("skills", { mandatory: [{ ...DEBUG(), version: "1" }] }))],
    ["source с лишним registration_id", withAssassinorum(put("skills", { mandatory: [{ name: "debugging", source: { kind: "imperium_bundled", registration_id: "r1" } }] }))],
    ["лишнее поле во втором элементе mandatory", withAssassinorum(put("skills", { mandatory: [DEBUG(), { ...DEBUG(), tree_hash: "x" }] }))],
    ["Ассасинорум: mcp.allow", withAssassinorum(put("mcp", { grants: [], allow: "all" }))],
  ];
  it.each(CASES)("%s", (_name, over) => {
    expect(load(over)).toEqual(failed("forbidden_field"));
  });
});

describe("templates: строка 3 — department_set_mismatch", () => {
  const swapped = () => {
    const list = rows();
    [list[0], list[1]] = [list[1] as Raw, list[0] as Raw];
    return list;
  };
  const CASES: [string, Raw][] = [
    ["нет munitorum", { departments: rows().filter((r) => r.id !== "munitorum") }],
    ["два hq", { departments: [row("hq", "Штаб"), ...rows()] }],
    ["hq вместо munitorum", withRow(6, put("id", "hq"))],
    ["researchers из словаря вместо free_traders", withRow(2, put("id", "researchers"))],
    ["девятое ведомство", { departments: [...rows(), row("custom:ops", "Своё")] }],
    ["другой порядок", { departments: swapped() }],
    ["шаблон без ведомства", withRow(3, put("id", ""))],
  ];
  it.each(CASES)("%s", (_name, over) => {
    expect(load(over)).toEqual(failed("department_set_mismatch"));
  });
});

describe("templates: строка 4 — language_not_ru", () => {
  it.each(["en-US", "ru", "RU-ru", ""])("language %j в одной строке", (language) => {
    expect(load(withRow(4, put("language", language)))).toEqual(failed("language_not_ru"));
  });
});

const dictionary = (change: (t: Raw) => void): Raw => {
  const t = texts();
  change(t);
  return { texts: t };
};

describe("templates: строка 5 — template_missing", () => {
  const CASES: [string, Raw][] = [
    ["текст result удалён из словаря", dictionary(without("result"))],
    ["text пуст", dictionary(put("handoff", { text: "" }))],
    ["text из пробелов и переводов строк", dictionary(put("report", { text: " \n\t" }))],
    ["поля text нет", dictionary(put("review", {}))],
    ["словаря нет", { texts: null }],
    ["нет ссылки result в templates", withRow(0, put("templates", { assignment: "assignment", handoff: "handoff", report: "report", review: "review" }))],
    ["ссылка на отсутствующий текст", withRow(0, put("templates", { ...REFS(), review: "verdict" }))],
    ["пустая ссылка", withRow(0, put("templates", { ...REFS(), review: "" }))],
    ["пустая ссылка при тексте под пустым ключом", { ...withRow(0, put("templates", { ...REFS(), review: "" })), ...dictionary(put("", { text: "x" })) }],
    ["ссылка на свойство прототипа", withRow(0, put("templates", { ...REFS(), review: "toString" }))],
    ["словарь с унаследованными текстами", { texts: Object.create(texts()) }],
  ];
  it.each(CASES)("%s", (_name, over) => {
    expect(load(over)).toEqual(failed("template_missing"));
  });
});

/** Закрытая схема файла текста (D483): объект ровно с одним полем `text` — непустой строкой. */
describe("templates: файл текста", () => {
  const CASES: [string, unknown, string][] = [
    ["неразобранное содержимое битого файла", '{"text": "Отчёт"', "invalid_structure"],
    ["строка вместо объекта", "Отчёт", "invalid_structure"],
    ["список", ["Отчёт"], "invalid_structure"],
    ["null", null, "invalid_structure"],
    ["число", 1, "invalid_structure"],
    ["text — число", { text: 1 }, "invalid_structure"],
    ["text — null", { text: null }, "invalid_structure"],
    ["text — список", { text: ["Отчёт"] }, "invalid_structure"],
    ["лишнее поле", { text: "Отчёт", lang: "ru" }, "forbidden_field"],
    ["лишний ключ __proto__", JSON.parse('{"text":"Отчёт","__proto__":1}') as unknown, "forbidden_field"],
    ["пустой text", { text: "" }, "template_missing"],
  ];
  it.each(CASES)("%s → отказ", (_name, file, code) => {
    expect(load(dictionary(put("report", file)))).toEqual(failed(code));
  });

  it("дефект файла, на который никто не ссылается, тоже отклоняет набор", () => {
    expect(load(dictionary(put("extra", "{")))).toEqual(failed("invalid_structure"));
    expect(load(dictionary(put("extra", { text: "x", a: 1 })))).toEqual(failed("forbidden_field"));
  });
});

describe("templates: строка 6 — assassinorum_mismatch", () => {
  const CASES: [string, Raw][] = [
    ["slug = other", withAssassinorum(put("slug", "other"))],
    ["slug равен не первому участнику", withRow(7, put("members", ["other", "assassinorum-specialist"]))],
    ["нет slug", withAssassinorum(without("slug"))],
    ["department = hq", withAssassinorum(put("department", "hq"))],
    ["нет department", withAssassinorum(without("department"))],
    ["kind = specialist", withAssassinorum(put("kind", "specialist"))],
    ["нет kind", withAssassinorum(without("kind"))],
    ["пустой mandatory", withAssassinorum(put("skills", { mandatory: [] }))],
    ["другое имя навыка", withAssassinorum(put("skills", { mandatory: [{ ...DEBUG(), name: "review" }] }))],
    ["source.kind = plugin", withAssassinorum(put("skills", { mandatory: [{ name: "debugging", source: { kind: "plugin" } }] }))],
    ["второй элемент рядом с отладкой", withAssassinorum(put("skills", { mandatory: [DEBUG(), { ...DEBUG(), name: "review" }] }))],
    ["отладка дважды", withAssassinorum(put("skills", { mandatory: [DEBUG(), DEBUG()] }))],
    ["элемент без name", withAssassinorum(put("skills", { mandatory: [{ source: { kind: "imperium_bundled" } }] }))],
    ["элемент без source", withAssassinorum(put("skills", { mandatory: [{ name: "debugging" }] }))],
    ["source без kind", withAssassinorum(put("skills", { mandatory: [{ name: "debugging", source: {} }] }))],
    ["нет skills.mandatory", withAssassinorum(put("skills", {}))],
    ["нет skills", withAssassinorum(without("skills"))],
    ["grants не пуст", withAssassinorum(put("mcp", { grants: ["grant-1"] }))],
    ["нет mcp", withAssassinorum(without("mcp"))],
    ["нет mcp.grants", withAssassinorum(put("mcp", {}))],
  ];
  it.each(CASES)("%s", (_name, over) => {
    expect(load(over)).toEqual(failed("assassinorum_mismatch"));
  });
});

describe("templates: порядок проверок — побеждает первая строка таблицы", () => {
  const two = (first: (r: Raw) => void, second: (r: Raw) => void): Raw => {
    const list = rows();
    first(list[6] as Raw);
    second(list[1] as Raw);
    return { departments: list };
  };
  const CASES: [string, Raw, string][] = [
    ["1 раньше 2", two(put("name", ""), put("model", {})), "invalid_structure"],
    ["1 (файл текста не объект) раньше 2", { ...withRow(0, put("model", {})), ...dictionary(put("report", "{")) }, "invalid_structure"],
    ["2 (поле в файле текста) раньше 3", { departments: rows().slice(1), ...dictionary(put("report", { text: "x", a: 1 })) }, "forbidden_field"],
    ["2 раньше 3", two(put("id", "hq"), put("permissions", [])), "forbidden_field"],
    ["3 раньше 4", two(put("id", "hq"), put("language", "en-US")), "department_set_mismatch"],
    ["4 раньше 5", two(put("language", "en-US"), put("templates", {})), "language_not_ru"],
    ["5 раньше 6", { ...withRow(6, put("templates", {})), ...withAssassinorum(put("slug", "other")) }, "template_missing"],
    ["1 (данные Ассасинорум) раньше 4", { ...withRow(0, put("language", "en-US")), assassinorum: null }, "invalid_structure"],
    ["2 (данные Ассасинорум) раньше 3", { departments: rows().slice(1), ...withAssassinorum(put("model", {})) }, "forbidden_field"],
  ];
  it.each(CASES)("%s", (_name, over, code) => {
    expect(load(over)).toEqual(failed(code));
  });
});
