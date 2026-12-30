import { expect, it } from "vitest";
import { maskSecrets } from "./mask.ts";

it("оставляет ключи JSON и поднимает путь с секретом до папки", () => {
  const fake = "ghp_" + "Z".repeat(36);
  const input = JSON.stringify({ [fake]: { path: "src/" + fake + ".ts", evidence: "В записи " + fake } });
  expect(maskSecrets(input)).toEqual({
    text: '{"' + fake + '":{"path":"src","evidence":"В записи [redacted]"}}',
    masked: 2,
  });
});

it("маскирует токен с переносом, исходный base64 и скрывает имя файла с токеном", () => {
  const token = "ghp_" + "Z".repeat(36);
  const wrapped = token.slice(0, 15) + "\n" + token.slice(15);
  const encoded = "Z2hwX1paWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWg==";
  const input = JSON.stringify({ title: "Значение " + wrapped, evidence: encoded, path: "src/доки/" + token + ".ts" });
  expect(maskSecrets(input)).toEqual({ text: '{"title":"Значение [redacted]\\n[redacted]","evidence":"[redacted]","path":"src/доки"}', masked: 3 });
});

it("оставляет перенос и соседний код после уже распознанного токена", () => {
  const token = "ghp_" + "Z".repeat(36);
  expect(maskSecrets(token + "\nreturn false")).toEqual({ text: "[redacted]\nreturn false", masked: 1 });
});

it("скрывает значение с переносом и отступом, сохраняя их, а также соседний код", () => {
  const first = "ghp_" + "Z".repeat(11);
  const rest = "Z".repeat(25);
  expect(maskSecrets(first + "\n  " + rest + "\nreturn false")).toEqual({
    text: "[redacted]\n  [redacted]\nreturn false", masked: 1,
  });
});

it("закрывает только сегмент URL с закодированным токеном", () => {
  const encoded = "Z2hwX1paWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWg==";
  const url = "https://example.test/config/" + encoded + "/status";
  expect(maskSecrets(url)).toEqual({ text: "https://example.test/config/[redacted]/status", masked: 1 });
});
