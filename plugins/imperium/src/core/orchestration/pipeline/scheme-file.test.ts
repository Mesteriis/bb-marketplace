import { expect, it } from "vitest";
import { readSchemeFile } from "./scheme-file.ts";

it("принимает новую схему целиком, даже если в прежней была исчезнувшая часть", () => {
  const prior = { blocks: [{ key: "old", title: "Старая группа", purpose: "Хранила", parts: ["removed"] }], rules: [] };
  const input = '{"blocks":[{"key":"store","title":"Хранение","purpose":"Хранит записи","parts":["db"]}],"rules":[]}';
  expect(readSchemeFile(input, new Set(["db"]), prior)).toEqual({ ok: true, scheme: {
    blocks: [{ key: "store", title: "Хранение", purpose: "Хранит записи", parts: ["db"] }], rules: [],
  } });
});

it("называет неизвестную, повторную и пропущенную части и оба неправильных конца правила", () => {
  const input = '{"blocks":[{"key":"one","title":"Приём","purpose":"Читает","parts":["a","unknown"]},{"key":"two","title":"Ответ","purpose":"Пишет","parts":["a"]}],"rules":[{"from":"absent","to":"gone","why":"Читает","state":"allowed"}]}';
  expect(readSchemeFile(input, new Set(["a", "b"]))).toEqual({ ok: false, problems: [
    'blocks[0].parts[1]: неизвестная часть "unknown"',
    'blocks[1].parts[0]: часть "a" уже входит в blocks[0].parts[0]',
    'rules[0].from: неизвестный блок "absent"',
    'rules[0].to: неизвестный блок "gone"',
    'blocks: часть "b" не распределена',
  ] });
});

it("отклоняет посторонние поля и негодный JSON с местами", () => {
  expect(readSchemeFile('{"blocks":[],"rules":[],"links":[]}', new Set())).toEqual({ ok: false, problems: ["links: неизвестное поле"] });
  expect(readSchemeFile("{", new Set())).toEqual({ ok: false, problems: ["$: файл не разбирается как JSON"] });
});

it("на карте из четырёх частей просит четыре блока и скрывает значение в ключе из сообщения об ошибке", () => {
  const credential = "ghp_" + "0123456789abcdefghij0123456789abcdef";
  const parts = new Set(["a", "b", "c", "d"]);
  const text = JSON.stringify({ blocks: [{ key: credential, title: "Приём", purpose: "Читает", parts: ["a", "b", "c", "d"] }], rules: [] });
  expect(readSchemeFile(text, parts)).toEqual({ ok: false, problems: [
    "blocks: требуется от 4 до 9 блоков",
    "blocks[0].key: значение похоже на секрет",
  ] });
});
