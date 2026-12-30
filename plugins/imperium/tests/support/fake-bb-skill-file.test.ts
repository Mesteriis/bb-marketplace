import { describe, expect, it } from "vitest";
import { createFakeBb } from "./fake-bb.ts";

// Двойник порта отказывает в чтении файла навыка так же, как хост: выход за каталог, абсолютный путь, путь вне списка
// файлов навыка и чужой навык. Иначе потребитель не увидит отказов на двойнике (T1314, находка 5).
describe("fake-bb: getSkillFileContent отказывает как хост", () => {
  const { ports } = createFakeBb();

  it.each(["../x", "/etc/passwd", "scripts/../SKILL.md", "C:/x", "a\\b", "", "scripts/a.sh", "SKILL.md/"])(
    "путь %j отвергается, как хост",
    async (path) => {
      expect(await ports.skills.getSkillFileContent("s1", path)).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
    },
  );

  it("чужой навык s2 (список пуст) → отказ", async () => {
    expect(await ports.skills.getSkillFileContent("s2", "SKILL.md")).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
  });

  it("SKILL.md навыка s1 из списка → содержимое без усечения", async () => {
    expect(await ports.skills.getSkillFileContent("s1", "SKILL.md")).toMatchObject({ ok: true, value: { truncated: false } });
  });
});
