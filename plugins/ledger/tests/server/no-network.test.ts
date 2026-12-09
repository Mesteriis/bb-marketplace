// Review of K3d-1/K3d-R, 5: the stands' common base closes the network — a public address is refused, the loopback is not.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixture.ts";

test("стенды не ходят в сеть: публичный адрес отклоняется общей опорой тестов", async () => {
  await assert.rejects(fetch("https://www.cbr.ru/scripts/XML_daily.asp"), { name: "TypeError", message: "Сеть на стенде закрыта: www.cbr.ru" });
  await assert.rejects(fetch("https://data-api.ecb.europa.eu/service/data/EXR"), { message: "Сеть на стенде закрыта: data-api.ecb.europa.eu" });
});
