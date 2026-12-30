import { expect, it } from "vitest";
import { canonicalize, exceedsJsonDepth, utf8Decode, utf8Encode } from "./canonical-json.ts";
import { parseEnvelope } from "./envelope.ts";

it("число вне безопасного диапазона сохраняет путь через вложенный контейнер", () => {
  expect(() => canonicalize({ rows: [9007199254740992] }, { safeIntegers: true }))
    .toThrow("$.rows[0]: целое вне ±(2^53−1) передаётся строкой");
});

it("скобки внутри строки и закрытие контейнера не увеличивают глубину", () => {
  expect(exceedsJsonDepth('[{"s":"\\"[{"},{}]', 2)).toBe(false);
  expect(exceedsJsonDepth('[{"s":[]}]', 2)).toBe(true);
});

it("кодек принимает верхнюю границу скаляра и отвергает следующее значение", () => {
  expect([...utf8Encode("\u{10ffff}")]).toEqual([244, 143, 191, 191]);
  expect(utf8Decode(Uint8Array.of(244, 143, 191, 191))).toBe("\u{10ffff}");
  expect(utf8Decode(Uint8Array.of(244, 144, 128, 128))).toBeNull();
});

it("разбор останавливается на первой ошибке каждой группы полей", () => {
  const unexpected = () => { throw new Error("Прочитано поле после отказа"); };
  const id = "00000000-0000-7000-8000-000000000000";
  const route = { proto: "imperium-fed/1", cluster_id: "c", from_node: id, to_node: id };
  expect(parseEnvelope({ proto: "", get cluster_id() { return unexpected(); } })).toBeNull();
  expect(parseEnvelope({ ...route, to_key_fp: "", get epoch() { return unexpected(); } })).toBeNull();
  expect(parseEnvelope({ ...route, to_key_fp: "0".repeat(64), epoch: 0, chan_seq: 1, msg_id: id,
    kind: "", get correlation_id() { return unexpected(); } })).toBeNull();
});

it("UTF-8 переходит с двух байтов на три при U+0800", () => {
  expect([...utf8Encode("\u07ff\u0800")]).toEqual([0xdf, 0xbf, 0xe0, 0xa0, 0x80]);
});

it("UTF-8 заменяет одиночные старшие и младшие суррогаты на U+FFFD", () => {
  expect([...utf8Encode("\ud800A\udfff")]).toEqual([0xef, 0xbf, 0xbd, 0x41, 0xef, 0xbf, 0xbd]);
});
