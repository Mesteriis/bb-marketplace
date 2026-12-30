// Служебное машины и редакторов (T1575): перечень общий для фиксации работы и поручения автору.

export const SERVICE_FOLDERS: readonly string[] = [".zed", ".serena", ".claude", ".idea", ".vscode"];
export const SERVICE_FILES: readonly string[] = [".DS_Store"];

/**
 * Служебное место пути `path` (от корня, разделитель `/`): папка с косой чертой на конце или сам файл; `null` — обычный путь.
 * `keep` — названное карточкой.
 */
export function servicePlace(path: string, keep: readonly string[] = []): string | null {
  if (keep.includes(path)) return null;
  const parts = path.split("/");
  const last = parts.length - 1;
  const at = parts.findIndex((part, i) => (i < last ? SERVICE_FOLDERS : SERVICE_FILES).includes(part));
  if (at < 0) return null;
  return `${parts.slice(0, at + 1).join("/")}${at < last ? "/" : ""}`;
}

const PATH_IN_TEXT = /[([{]*(?:`([^`\r\n]+)`|"([^"\r\n]+)"|'([^'\r\n]+)'|«([^»\r\n]+)»)(?=$|\s|[.,;:!?)}\]]+(?=\s|$))|\S+/gu;

/** Упоминание даёт исключение только для полного пути от корня. */
export function namedService(texts: ReadonlyArray<string | null | undefined>): string[] {
  const paths = new Set<string>();
  for (const [word, backticks, double, single, guillemets] of texts.join("\n").matchAll(PATH_IN_TEXT)) {
    // Знак в конце слова — пунктуация предложения; в кавычках он часть имени.
    const path = (backticks ?? double ?? single ?? guillemets ?? word.replace(/[.,;:!?)}\]]+$/, "")).replace(/^\.\//, "");
    if (path.split("/").some((part) => part === "" || part === "." || part === "..")) continue;
    if (!/[*?\[\]\\\p{Cc}]/u.test(path) && servicePlace(path) !== null) paths.add(path);
  }
  return [...paths];
}
