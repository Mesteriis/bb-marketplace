import { z } from "zod";

/** Длинный текст агента укорачивается, а не возвращает отчёт: потерять хвост описания дешевле, чем всю работу. */
export const clipped = (max: number) => z.string().trim().min(1).transform(value => {
  const signs = [...value];
  return signs.length <= max ? value : signs.slice(0, max - 1).join("") + "…";
});

/** Что именно не так с полем: одного его имени агенту мало, и он повторяет ту же сдачу. */
export function reportIssue(error: z.ZodError): { readonly field: string; readonly hint: string } {
  const issue = error.issues[0];
  // Ключ объекта сочиняет агент: в возврат идёт только похожее на имя поля.
  const field = issue?.path.map(part => /^[\w-]{1,64}$/.test(String(part)) ? String(part) : "?").join(".") || "$";
  switch (issue?.code) {
    case "invalid_type": return { field, hint: `поле пропущено или другого типа, нужен ${issue.expected}` };
    case "invalid_value": return { field, hint: `допустимо: ${issue.values.map(String).join(", ")}` };
    case "too_small": return { field, hint: "поле пустое" };
    case "too_big": return { field, hint: `не больше ${issue.maximum}` };
    case "invalid_format": return { field, hint: "латинские буквы, цифры, точка, дефис и подчёркивание, до 64 знаков" };
    default: return { field, hint: "не по формату из поручения" };
  }
}
