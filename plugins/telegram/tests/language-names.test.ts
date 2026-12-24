// Названия языков — на языке интерфейса, в списке с прописной; неизвестный код показывается как есть.
import { expect, test } from "vitest";
import { languageName, languageOptions } from "../src/ui/language-names.ts";

test("names languages in the interface language, capitalized for a list", () => {
  expect(["de", "en", "ru"].map((code) => languageName(code, "ru"))).toEqual(["Немецкий", "Английский", "Русский"]);
  expect(["de", "en"].map((code) => languageName(code, "en"))).toEqual(["German", "English"]);
});

test("shows an unknown code as it is", () => {
  expect(languageName("qzx", "ru")).toBe("qzx");
});

test("sorts the list by the shown names", () => {
  expect(languageOptions(["en", "de", "uk"], "ru").map(({ value }) => value)).toEqual(["en", "de", "uk"]);
  expect(languageOptions(["en", "de", "uk"], "en").map(({ value }) => value)).toEqual(["en", "de", "uk"]);
  expect(languageOptions(["ru", "de"], "ru").map(({ label }) => label)).toEqual(["Немецкий", "Русский"]);
});
