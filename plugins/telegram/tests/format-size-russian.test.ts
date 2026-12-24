// Размеры файлов: в русском интерфейсе — русские единицы и десятичная запятая; английские прежние.
import { expect, test } from "vitest";
import { formatSize } from "../src/ui/format-size.ts";

test.each([
  [0, "0 Б"],
  [1023, "1\u00a0023 Б"],
  [1024, "1 КиБ"],
  [1536, "1,5 КиБ"],
  [1048576, "1 МиБ"],
  [2621440, "2,5 МиБ"],
  [1073741824, "1 ГиБ"],
])("writes %i bytes in Russian", (bytes, text) => {
  expect(formatSize(bytes, "ru")).toBe(text);
});

test.each([[0, "0 B"], [1024, "1 KiB"], [1048576, "1 MiB"], [1073741824, "1 GiB"]])("keeps the English units for %i bytes", (bytes, text) => {
  expect(formatSize(bytes, "en")).toBe(text);
});
