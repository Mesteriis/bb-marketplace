/** Название объекта по идентификатору; `undefined` — панель его не читала. */
export type NameOf = (id: string, field?: "project") => string | undefined;
