import { describe, expect, it } from "vitest";
import { validateItem } from "./items.ts";

// Основа: пункт с источником и версией в формате номера. Требование: проверка (2) карточки P7-01.
const base = {
  id: "b1",
  kind: "brief",
  category: "rules",
  scope: "shared",
  author: "owner",
  access: "project",
  sizeBytes: 10,
  sourceUri: "brief://t1",
  version: "v1",
};

const HASH64 = "a".repeat(64);
const SHA40 = "a1b2c3d4e5f60718293a4b5c6d7e8f9011223344";
const SHA64 = "a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff";

const errorOf = (raw: unknown) => {
  const r = validateItem(raw);
  return r.ok ? null : r.error;
};

describe("состав пункта: проверка (1) — поля переписки и транскрипта не допускаются", () => {
  it("пункт с полным набором полей принимается", () => {
    const r = validateItem(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.id).toBe("b1");
  });

  it.each(["transcript", "messages", "chat", "conversation"])("лишнее поле %s отклоняется forbidden_field", (field) => {
    expect(errorOf({ ...base, [field]: "текст" })).toEqual({ code: "forbidden_field", id: "b1" });
  });

  it("объект транскрипта в revision отклоняется invalid_input, у artifact и у brief", () => {
    expect(errorOf({ ...base, kind: "artifact", revision: { transcript: "x" } })).toEqual({
      code: "invalid_input",
      id: "b1",
    });
    expect(errorOf({ ...base, revision: { transcript: "x" } })).toEqual({ code: "invalid_input", id: "b1" });
  });

  it("revision вне артефакта, если не целое число, отклоняется", () => {
    expect(errorOf({ ...base, revision: 1.5 })).toMatchObject({ code: "invalid_input" });
    expect(errorOf({ ...base, revision: "2" })).toMatchObject({ code: "invalid_input" });
  });

  it("размер: -1, 1.5, null не принимаются; некорректный объект — invalid_input", () => {
    expect(errorOf({ ...base, sizeBytes: -1 })).toMatchObject({ code: "invalid_input" });
    expect(errorOf({ ...base, sizeBytes: 1.5 })).toMatchObject({ code: "invalid_input" });
    expect(errorOf({ ...base, sizeBytes: null })).toMatchObject({ code: "invalid_input" });
    expect(validateItem(null)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(validateItem([])).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it.each([
    ["scope", ""],
    ["author", ""],
    ["access", ""],
  ])("пустое поле %s отклоняется invalid_input", (field, value) => {
    expect(errorOf({ ...base, [field]: value })).toMatchObject({ code: "invalid_input" });
  });

  it("опциональные текстовые поля — строки: объект в commit, version или hash отклоняется invalid_input", () => {
    expect(errorOf({ ...base, version: { x: 1 } })).toMatchObject({ code: "invalid_input" });
    expect(errorOf({ ...base, version: undefined, hash: HASH64, commit: { x: 1 } })).toMatchObject({
      code: "invalid_input",
    });
  });
});

describe("источник и вид: проверка (2), R14-02", () => {
  it.each(["brief", "contract", "artifact", "file", "doc", "decision", "requirement"])(
    "вид %s без источника отклоняется missing_source",
    (kind) => {
      const extra = kind === "artifact" ? { revision: 1 } : kind === "file" ? { commit: SHA40 } : {};
      expect(errorOf({ ...base, kind, ...extra, sourceUri: undefined })).toEqual({ code: "missing_source", id: "b1" });
    },
  );

  it("неизвестный вид и неизвестная категория отклоняются", () => {
    expect(errorOf({ ...base, kind: "chat" })).toEqual({ code: "unknown_kind", id: "b1" });
    expect(errorOf({ ...base, category: "переписка" })).toEqual({ code: "unknown_category", id: "b1" });
  });

  it("пункт без версии, hash и commit отклоняется unversioned_reference", () => {
    expect(errorOf({ ...base, version: undefined })).toEqual({ code: "unversioned_reference", id: "b1" });
  });

  it("контракт без версии и без hash отклоняется unversioned_reference", () => {
    expect(errorOf({ ...base, kind: "contract", version: undefined })).toEqual({
      code: "unversioned_reference",
      id: "b1",
    });
  });

  it("решение с версией-номером принимается; doc с hash из 64 знаков принимается", () => {
    expect(validateItem({ ...base, kind: "decision", version: "v2" }).ok).toBe(true);
    expect(validateItem({ ...base, kind: "doc", version: undefined, hash: HASH64 }).ok).toBe(true);
  });
});

describe("формат версии: принимается формат, а не список запрещённых слов (ruling T1131 п. 5)", () => {
  // (а) номер: необязательная v, цифры, точечные части, без суффикса; (б) ULID по data-schema.md: 26 знаков Crockford.
  it.each(["1", "v1", "1.2.3", "01ARZ3NDEKTSV4RRFFQ69G5FAV"])("версия %s принимается", (version) => {
    expect(validateItem({ ...base, version }).ok).toBe(true);
  });

  it.each([
    "rev-1",
    "1.0-latest",
    "v1-head",
    "2-SNAPSHOT",
    "v2.0-rc1",
    "latest",
    "LATEST",
    "latest-stable",
    "stable",
    "newest",
    "HEAD~0",
    "refs/heads/main",
    "main",
    "v1 beta",
    "01ARZ3NDEKTSV4RRFFQ69G5FA", // 25 знаков
    "01ARZ3NDEKTSV4RRFFQ69G5FAVX", // 27 знаков
    "01arz3ndektsv4rrffq69g5fav", // строчные
    "01ARZ3NDEKTSV4RRFFQ69G5FAI", // буква I
    "01ARZ3NDEKTSV4RRFFQ69G5FAL", // буква L
    "01ARZ3NDEKTSV4RRFFQ69G5FAO", // буква O
    "01ARZ3NDEKTSV4RRFFQ69G5FAU", // буква U
  ])("значение %s вне формата отклоняется unversioned_reference", (version) => {
    expect(errorOf({ ...base, version })).toEqual({ code: "unversioned_reference", id: "b1" });
  });

  it("hash: 64 строчных шестнадцатеричных знака; 63, 65, 'latest' и заглавные — отказ", () => {
    const doc = { ...base, kind: "doc", version: undefined };
    expect(validateItem({ ...doc, hash: HASH64 }).ok).toBe(true);
    expect(errorOf({ ...doc, hash: "a".repeat(63) })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...doc, hash: "a".repeat(65) })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...doc, hash: "latest" })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...doc, hash: "A".repeat(64) })).toMatchObject({ code: "unversioned_reference" });
  });

  it("любое заполненное поле вне формата отклоняет пункт, даже если другое поле точное", () => {
    expect(errorOf({ ...base, version: "v1", hash: "latest" })).toEqual({ code: "unversioned_reference", id: "b1" });
    expect(errorOf({ ...base, version: "latest", hash: HASH64 })).toEqual({ code: "unversioned_reference", id: "b1" });
  });

  it("файл: commit из 40 или 64 строчных hex; 7, 39, 41 знак и HEAD — отказ", () => {
    const file = { ...base, kind: "file", version: undefined, sourceUri: "repo://src/a.ts" };
    expect(validateItem({ ...file, commit: SHA40 }).ok).toBe(true);
    expect(validateItem({ ...file, commit: SHA64 }).ok).toBe(true);
    expect(errorOf({ ...file, commit: undefined })).toEqual({ code: "unversioned_reference", id: "b1" });
    expect(errorOf({ ...file, commit: SHA40.slice(0, 7) })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...file, commit: SHA40.slice(0, 39) })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...file, commit: `${SHA40}0` })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...file, commit: "HEAD" })).toMatchObject({ code: "unversioned_reference" });
  });

  it("артефакт: ревизия 1 и 2 принимаются; без ревизии, 0, 'latest', 2.5 — unversioned_reference", () => {
    const art = { ...base, kind: "artifact", version: undefined, sourceUri: "artifact://a1" };
    expect(errorOf({ ...art, revision: undefined })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...art, revision: 0 })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...art, revision: "latest" })).toMatchObject({ code: "unversioned_reference" });
    expect(errorOf({ ...art, revision: 2.5 })).toMatchObject({ code: "unversioned_reference" });
    expect(validateItem({ ...art, revision: 1 }).ok).toBe(true);
    expect(validateItem({ ...art, revision: 2 }).ok).toBe(true);
  });
});

describe("резюме: проверка (4) — summary дополняет источник и указывает на него (ruling T1131 п. 3)", () => {
  const summary = { ...base, kind: "summary", sourceUri: "doc://d1", summarizes: "d1" };

  it("summary с полем summarizes принимается", () => {
    expect(validateItem(summary).ok).toBe(true);
  });

  it("summary без summarizes отклоняется summary_without_source", () => {
    expect(errorOf({ ...summary, summarizes: undefined })).toEqual({ code: "summary_without_source", id: "b1" });
  });

  it("summarizes у пункта другого вида отклоняется invalid_input", () => {
    expect(errorOf({ ...base, summarizes: "d1" })).toMatchObject({ code: "invalid_input" });
  });

  it("вид chat и неизвестный вид резюме отклоняются unknown_kind", () => {
    expect(errorOf({ ...summary, kind: "resume" })).toMatchObject({ code: "unknown_kind" });
  });
});

describe("знания и категории: проверка (5), негативные — отозванное знание не включается", () => {
  it("знание без статуса отклоняется invalid_input", () => {
    expect(errorOf({ ...base, category: "knowledge" })).toMatchObject({ code: "invalid_input" });
  });

  it("отозванное знание отклоняется revoked_knowledge в категории knowledge", () => {
    expect(errorOf({ ...base, category: "knowledge", knowledgeStatus: "revoked" })).toEqual({
      code: "revoked_knowledge",
      id: "b1",
    });
  });

  it.each(["rules", "profile", "task"])("отозванный пункт в категории %s отклоняется revoked_knowledge", (category) => {
    expect(errorOf({ ...base, category, knowledgeStatus: "revoked" })).toEqual({
      code: "revoked_knowledge",
      id: "b1",
    });
  });

  it("статус знания допустим только у категории knowledge", () => {
    expect(errorOf({ ...base, category: "task", knowledgeStatus: "verified" })).toMatchObject({
      code: "invalid_input",
    });
  });

  it.each(["proposed", "verified", "stale"])("знание со статусом %s принимается на этапе проверки пункта", (status) => {
    expect(validateItem({ ...base, category: "knowledge", knowledgeStatus: status }).ok).toBe(true);
  });
});
