// P7-08b: форма значения, которое сравнивается буквально и пишется мимо очистки (correlation_id, dedupe_key и т. п.):
// свободному тексту в неё не поместиться. Проверяется на входе; известное значение при записи отклоняет `Cleaner.literal`.
export const isClosedId = (value: unknown): boolean => typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);

/** Имя релиза (`accepted_in_release`): та же форма и `+` сборки, `1.2.0+3` (D913). */
export const isReleaseName = (value: unknown): boolean => typeof value === "string" && /^[A-Za-z0-9._:+-]{1,128}$/.test(value);
