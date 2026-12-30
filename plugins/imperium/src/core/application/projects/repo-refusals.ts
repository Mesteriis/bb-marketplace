// Причины отказа источника фактов репозитория и разбор адреса. Лист без импортов проекта: его берёт host-вход (P3C-09b), а
// в процесс на машине владельца не должны попадать журнал команд и исполнитель.
export { REPO_CONFIG_FILES, REPO_CONFIG_ISSUES, REPO_REFUSALS, REPO_SETTING_NAME, type RepoRefusal } from "../../ports/repo-refusal.ts";

// Адрес удалённого репозитория разбирается по закрытому перечню форм (T1413-r1): что не разобрано однозначно, то не
// хранится — очистка «как вышло» оставляет секрет либо подменяет узел.
const HOST = "(?:[A-Za-z0-9_][A-Za-z0-9_.-]*|\\[[0-9A-Fa-f:.]+\\])";
/** `https://` и `ssh://`: учётные данные ищутся только до первого `/`, `?`, `#`. */
const URL_FORM = /^(https|ssh):\/\/([^/?#]*)(\/[^?#]*)?(?:[?#].*)?$/i;
const HOST_PORT = new RegExp(`^${HOST}(:[0-9]{1,5})?$`);
/** `[user@]host:путь`; в пути нет `@`, `:`, `?`, `#`, и он не начинается с `//` — это схема. */
const SCP_FORM = new RegExp(`^(?:[A-Za-z0-9._-]+@)?(${HOST}):(?!\\/\\/)([A-Za-z0-9._~+%/-]+)$`);
/** Локальный путь — только абсолютный, без `@` и параметров. */
const LOCAL_FORM = /^\/(?!\/)(?:[^@?#]*[^@?#\s])?$/;
const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}]/u;

function urlAddress([, scheme, authority, path = ""]: RegExpExecArray): string | undefined {
  const at = (authority as string).lastIndexOf("@");
  const hostPort = HOST_PORT.exec((authority as string).slice(at + 1));
  // Без `@` «узел:цифры» перед путём с `@` неотличимо от пароля с незакодированной косой.
  if (hostPort === null || (at < 0 && hostPort[1] !== undefined && path.includes("@"))) return undefined;
  return `${scheme}://${hostPort[0]}${path}`;
}

/** Адрес без учётных данных, параметров и фрагмента; `undefined` — форма не из перечня. */
export function storedAddress(value: unknown): string | undefined {
  if (typeof value !== "string" || INVISIBLE.test(value)) return undefined;
  if (LOCAL_FORM.test(value)) return value;
  if (/\s/.test(value)) return undefined;
  const url = URL_FORM.exec(value);
  if (url !== null) return urlAddress(url);
  const scp = SCP_FORM.exec(value);
  return scp === null ? undefined : `${scp[1]}:${scp[2]}`;
}
