// Tax audit, «Обязанности, для которых Ledger не даёт готовой декларации»: an honest list on «Налоги Испании» — text and
// official links only, each «проверить с бухгалтером»; nothing is counted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { notCounted } from "../../src/core/spain-tax/not-counted.ts";

test("перечень: 111/190, 115/180, 347, 390, 036, 720/721, книги учёта — по ссылке AEAT и с пометкой «проверить с бухгалтером»", () => {
  assert.deepEqual(notCounted.map(row => row.models), ["111 / 190", "115 / 180", "347", "390", "036", "720 / 721", "Libros registro"]);
  assert.deepEqual(notCounted.flatMap(row => row.links.map(link => link.url)), [
    "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GH01.shtml", "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI10.shtml",
    "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GH02.shtml", "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI00.shtml",
    "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI27.shtml", "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/G412.shtml",
    "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/G322.shtml", "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI34.shtml",
    "https://sede.agenciatributaria.gob.es/Sede/procedimientoini/GI55.shtml", "https://sede.agenciatributaria.gob.es/Sede/irpf/Obligaciones.html",
  ]);
  for (const row of notCounted) assert.ok(row.text.endsWith("Проверить с бухгалтером."), row.models);
});
