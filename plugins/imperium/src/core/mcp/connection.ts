// P6A-05, пункт (7), D502 и T1336-r1: назначение и форма подключения. Закрытая схема (`schema.md` §4): каждое поле
// проверяется по своему виду, лишние ключи отказывают без имени ключа. Секрет исключается формой записи, сканера нет
// (модулю mcp граф запрещает импорт context). В отказе — только имя поля-пути, значение не попадает. Классификатор
// назначения подаётся снаружи; закрытый вариант композиции до P6A-05b — любой дескриптор `unknown`. Запись реестра
// только командой (признак `journal`), событие пишет execute.

export type DescriptorClass = "worker_mcp" | "bb_control" | "unknown";

export interface ConnectionInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null;
  readonly transport: string;
  readonly descriptor: Readonly<Record<string, unknown>>;
  readonly credential_ref?: string | null;
  readonly auth?: unknown;
  readonly protocol_version_pinned?: string | null;
  readonly owner_scope?: string | null;
}

export interface ConnectionStore {
  insert(row: ConnectionInput): void;
}

export type ConnectionCode =
  | "connection_invalid"
  | "connection_secret_forbidden"
  | "forbidden_connection_kind"
  | "mcp_write_requires_command";

export type RegisterResult =
  | { readonly ok: true; readonly value: ConnectionInput }
  | { readonly ok: false; readonly error: { readonly code: ConnectionCode; readonly params: Readonly<Record<string, string>>; readonly message: string } };

/** Признак записи: `command` — вызов из команды каталога, `direct` — без команды. Общий для привязки и права. */
export interface WriteContext {
  readonly journal: "command" | "direct";
}

/** Закрытый вариант композиции до P6A-05b: любой дескриптор — `unknown`. */
export const CLOSED_CLASSIFIER = (_descriptor: unknown): DescriptorClass => "unknown";

const TOP_KEYS = ["id", "name", "description", "transport", "descriptor", "credential_ref", "auth", "protocol_version_pinned", "owner_scope"] as const;
const STDIO_KEYS = ["executable", "expected_version", "expected_hash", "args_template", "cwd", "env_allowlist"] as const;
const HTTP_KEYS = ["base_url", "tls", "redirects", "network_policy_ref"] as const;
const TRANSPORTS = ["stdio", "streamable_http", "legacy_http_sse"] as const;

/** D508: имя ссылки на секрет (как value-ref.ts:21). */
const REF_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const PROTOCOL = /^\d{4}-\d{2}-\d{2}$/;
const SCOPE_TOKEN = /^[A-Za-z0-9_.:/-]{1,128}$/;
const ABS_PATH = /^\/[^\s=?#@]*$/;
const VERSION = /^[0-9A-Za-z._+-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Флаг или имя параметра с секретным словом: сверяется имя, не значение; без учёта регистра; `[\s\S]` — значение с переводом строки. */
const SECRET_NAME = /^-{0,2}[a-z0-9_-]*?(token|secret|password|passwd|apikey|api[-_]key|authorization|bearer)(=[\s\S]*)?$/i;
const SECRET_BEARER = /^bearer[ \t]/i;
const SECRET_AUTH_HEADER = /authorization\s*:/i;
/** URL с паролем внутри элемента аргументов. Имя пользователя не содержит «:» — разделитель единственный, перебора нет. */
const DSN_PASSWORD = /:\/\/[^/\s@:]*:[^/\s@]+@/;
/** base_url: строгий ASCII-формат, без учётных данных, запроса и фрагмента (проверяются отдельно как секрет). */
const BASE_URL = /^https?:\/\/([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?(\/[A-Za-z0-9._~%/-]*)?$/;
/** Метка host: не пуста и не начинается и не кончается дефисом. */
const HOST_LABEL = /^(?!-)[A-Za-z0-9-]+(?<!-)$/;
const MAX_PORT = 65_535;

type Check = { readonly code: ConnectionCode; readonly field: string } | null;
const bad = (field: string): Check => ({ code: "connection_invalid", field });
const secret = (field: string): Check => ({ code: "connection_secret_forbidden", field });
const isText = (v: unknown, re: RegExp): boolean => typeof v === "string" && re.test(v);
const isNil = (v: unknown): boolean => v === undefined || v === null;
const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Лишний ключ — отказ с путём уровня, без имени ключа. */
function closedKeys(obj: Readonly<Record<string, unknown>>, allowed: readonly string[], level: string): Check {
  return Object.keys(obj).every((k) => allowed.includes(k)) ? null : bad(level);
}

/** Строка-значение или отсутствие; иное — отказ. */
function optionalText(v: unknown, re: RegExp, field: string): Check {
  return isNil(v) || isText(v, re) ? null : bad(field);
}

function credentialCheck(ref: unknown): Check {
  return optionalText(ref, REF_NAME, "credential_ref");
}

/** Формат адреса: сам URL, метки host (точка в конце допустима) и порт в пределах. */
function isBaseUrl(url: unknown): boolean {
  const parts = typeof url === "string" ? BASE_URL.exec(url) : null;
  if (parts === null) return false;
  const [, host = "", port = "0"] = parts;
  return Number(port) <= MAX_PORT && host.replace(/\.$/, "").split(".").every((label) => HOST_LABEL.test(label));
}

const issuerCheck = (issuer: unknown): Check => (isNil(issuer) || isBaseUrl(issuer) ? null : bad("auth.oauth.issuer"));

const scopesCheck = (scopes: unknown): Check =>
  isNil(scopes) || (Array.isArray(scopes) && scopes.every((s) => isText(s, SCOPE_TOKEN))) ? null : bad("auth.oauth.scopes");

function oauthCheck(oauth: unknown): Check {
  if (!isObject(oauth) || oauth.flow !== "auth_code_pkce") return bad("auth.oauth");
  return closedKeys(oauth, ["issuer", "scopes", "flow"], "auth.oauth") ?? issuerCheck(oauth.issuer) ?? scopesCheck(oauth.scopes);
}

/** auth: `none`, `credential_ref` или `oauth` по schema.md §4; значения секрета — отказ по форме. */
function authCheck(auth: unknown): Check {
  if (isNil(auth) || auth === "none" || auth === "credential_ref") return null;
  if (!isObject(auth)) return bad("auth");
  return closedKeys(auth, ["oauth"], "auth") ?? oauthCheck(auth.oauth);
}

/** base_url: сначала секрет (учётные данные, запрос, фрагмент), затем формат. */
function baseUrlCheck(url: unknown): Check {
  if (typeof url !== "string") return bad("descriptor.base_url");
  const authority = url.replace(/^https?:\/\//i, "").split(/[/?#]/)[0] ?? "";
  if (authority.includes("@")) return secret("descriptor.base_url");
  if (/[?#]/.test(url)) return secret("descriptor.base_url");
  return isBaseUrl(url) ? null : bad("descriptor.base_url");
}

function envCheck(list: unknown): Check {
  if (!Array.isArray(list)) return bad("descriptor.env_allowlist");
  for (const [i, item] of list.entries()) {
    const field = `descriptor.env_allowlist.${i}`;
    if (typeof item !== "string") return bad(field);
    if (item.includes("=")) return secret(field);
    if (!ENV_NAME.test(item)) return bad(field);
  }
  return null;
}

/** Элемент аргументов: управляющие знаки — отказ; секретное имя, Bearer, Authorization:, URL с паролем — отказ. */
function argItemCheck(item: unknown, field: string): Check {
  if (typeof item !== "string" || /[\x00-\x08\x0b-\x1f\x7f]/.test(item)) return bad(field);
  if (SECRET_BEARER.test(item) || SECRET_NAME.test(item) || SECRET_AUTH_HEADER.test(item) || DSN_PASSWORD.test(item)) {
    return secret(field);
  }
  return null;
}

function argsCheck(list: unknown): Check {
  if (!Array.isArray(list)) return bad("descriptor.args_template");
  for (const [i, item] of list.entries()) {
    const failed = argItemCheck(item, `descriptor.args_template.${i}`);
    if (failed !== null) return failed;
  }
  return null;
}

function stdioCheck(d: Readonly<Record<string, unknown>>): Check {
  if (!isText(d.executable, ABS_PATH)) return bad("descriptor.executable");
  if (!isNil(d.cwd) && !isText(d.cwd, ABS_PATH)) return bad("descriptor.cwd");
  if (!isNil(d.expected_version) && !isText(d.expected_version, VERSION)) return bad("descriptor.expected_version");
  if (!isNil(d.expected_hash) && !isText(d.expected_hash, SHA256)) return bad("descriptor.expected_hash");
  return envCheck(d.env_allowlist) ?? argsCheck(d.args_template);
}

function httpCheck(d: Readonly<Record<string, unknown>>): Check {
  if (d.tls !== undefined && d.tls !== "verify") return bad("descriptor.tls");
  if (d.redirects !== undefined && d.redirects !== "none" && d.redirects !== "same_origin") return bad("descriptor.redirects");
  return optionalText(d.network_policy_ref, REF_NAME, "descriptor.network_policy_ref") ?? baseUrlCheck(d.base_url);
}

/** Обязательные поля записи и наличие дескриптора. */
function identityCheck(input: Readonly<Record<string, unknown>>): Check {
  if (!isText(input.id, ID)) return bad("id");
  if (!isText(input.name, NAME)) return bad("name");
  if (!isText(input.description ?? "", /^[^\x00-\x1f\x7f]{0,512}$/)) return bad("description");
  return isObject(input.descriptor) ? null : bad("descriptor");
}

/** Проверки формы в порядке карточки: запись, ключи, значения полей, ссылка, дескриптор по виду транспорта. */
function shapeCheck(input: unknown): Check {
  if (!isObject(input)) return bad("record");
  return closedKeys(input, TOP_KEYS, "record") ?? identityCheck(input)
    ?? transportCheck(input) ?? optionalText(input.owner_scope, NAME, "owner_scope")
    ?? optionalText(input.protocol_version_pinned, PROTOCOL, "protocol_version_pinned")
    ?? credentialCheck(input.credential_ref) ?? authCheck(input.auth);
}

function transportCheck(input: Readonly<Record<string, unknown>>): Check {
  const d = input.descriptor as Readonly<Record<string, unknown>>;
  if (input.transport === "stdio") return closedKeys(d, STDIO_KEYS, "descriptor") ?? stdioCheck(d);
  if (input.transport === "streamable_http" || input.transport === "legacy_http_sse") {
    return closedKeys(d, HTTP_KEYS, "descriptor") ?? httpCheck(d);
  }
  return TRANSPORTS.includes(input.transport as never) ? null : bad("transport");
}

const fail = (code: ConnectionCode, field: string | null, kind?: DescriptorClass): RegisterResult => ({
  ok: false,
  error: {
    code,
    params: kind !== undefined ? { kind } : field !== null ? { field } : {},
    message: code === "forbidden_connection_kind"
      ? "Подключение не принадлежит рабочему агенту; регистрация отклонена."
      : code === "mcp_write_requires_command"
        ? "Запись реестра MCP возможна только командой каталога."
        : code === "connection_secret_forbidden"
          ? "Подключение содержит секрет; в отказе указано только имя поля."
          : "Подключение не прошло проверку формы; в отказе указано только имя поля.",
  },
});

/**
 * Регистрация: признак команды → закрытая форма → класс назначения. Только класс `worker_mcp` пишет строку через
 * `store`; любой отказ — 0 записей. Событие функция не пишет: его пишет команда (`execute`).
 */
export function registerConnection(
  input: ConnectionInput,
  classify: (descriptor: unknown) => DescriptorClass,
  store: ConnectionStore,
  write: WriteContext,
): RegisterResult {
  if (write.journal !== "command") return fail("mcp_write_requires_command", null);
  const shape = shapeCheck(input);
  if (shape !== null) return fail(shape.code, shape.field);
  const kind = classify(input.descriptor);
  if (kind !== "worker_mcp") return fail("forbidden_connection_kind", null, kind);
  store.insert(input);
  return { ok: true, value: input };
}
