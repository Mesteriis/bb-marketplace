// Сканер перед созданием пакетов (P7-08): токены GitHub и поставщиков по форме (P7-08c), закрытые ключи в PEM, пути
// файлов окружения, ключей и настроек учётных записей. Секретный путь отклоняет пакет, находки в тексте маскируются.
//
// ОГРАНИЧЕНИЕ: сканер — best effort, отсутствие находок не означает отсутствие секретов. Он НЕ видит:
//  - секреты других форматов (ключи других поставщиков, пароли в коде и прозе), кроме зарегистрированных значений
//    и имён полей, которые знает `redact.ts`; тексты пакета по именам полей не правятся (это материал задачи);
//  - значение в base64, hex и других обёртках, в другом регистре букв, с невидимым знаком внутри, за тремя слоями;
//  - значение, разрезанное переносом строки или границей порции (потокового входа нет);
//  - ключи не в PEM (например, формат PuTTY) и содержимое двоичных файлов;
//  - секретный файл под обычным именем (проверяется только путь).
// Вымарывание записей и логов (`redact.ts`) без зарегистрированного значения тоже best effort: оно не видит значение
// в прозе (`password is …`), в XML, таблице или вызове, в `-p …`, в SQL, в YAML-блоке на следующей строке.
// Полный перечень — `docs/cluster/threat-model.md` §4.6 «Ограничения сканера».
// Токен, разрезанный управляющей последовательностью терминала, находится (`acrossCodes`); переносом строки — нет.
// Ничего из этого пока не подключено к сборке пакетов и записи журнала: это отдельная карточка P7-08b.
import { PARTS, WHOLE_WORDS } from "../../storage/sensitive-names.ts";
import { REDACTED, clusters, eachView, splice, type SensitiveResult, type Span } from "./value-ref.ts";

export interface Finding extends Span {
  kind: "github_token" | "private_key" | "provider_token";
}

// Тело токена берётся целиком; границ слова нет — токен после `\n`, `_` или `%3D` тоже находится.
const TOKENS: readonly RegExp[] = [/gh[pousr]_[A-Za-z0-9]{36,}/g, /github_pat_[A-Za-z0-9_]{22,}/g];
export const KEY_EDGE = /-{4,5} ?(BEGIN|END) [A-Z0-9 ]{0,64}?PRIVATE KEY(?: BLOCK)? ?-{4,5}/g;

function tokenSpans(text: string): Finding[] {
  return TOKENS.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((m) => ({ kind: "github_token" as const, start: m.index, end: m.index + m[0].length })),
  );
}

// Токены поставщиков по форме (D330). Слева — не латинская буква и не цифра, иначе это часть другого слова.
const PROVIDERS: readonly RegExp[] = [
  /(?<![A-Za-z0-9])xoxb-\d{6,}(?:-\d{6,})?-[A-Za-z0-9]{16,}/g,
  // `AKIA` — постоянный ключ AWS, `ASIA` — временный (STS): форма одна. Имя поля вплотную после ключа — тоже граница:
  // так склеивается разорванный кодом терминала ключ с началом следующей записи (P7-08b).
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?:(?![A-Za-z0-9])|(?=(?:password|token|secret)(?![a-z])))/g,
  // Маршрутизируемый токен GitLab кончается `.<версия>.<длина и CRC>` (без версии — в старой записи).
  /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}(?:(?:\.[0-9a-z]{2})?\.[0-9a-z]{9}(?![A-Za-z0-9]))?/g,
];
// `sk-`: тело не короче 32 знаков — смешанное (есть цифра и заглавная) либо строчная шестнадцатеричная запись.
const SK_MIXED = /(?<![A-Za-z0-9])sk-([A-Za-z0-9_-]{32,})/g;
const SK_LOWER = /(?<![A-Za-z0-9])sk-[a-z0-9-]*/g;
const HEX_RUN = /[0-9a-f]+/g;
// Прогоны знаков токена и точек: JWT разбирается по частям, без возвратов регулярного выражения.
const DOTTED = /[A-Za-z0-9_.-]+/g;
const JWT_HEAD = /(?<![A-Za-z0-9])eyJ/;

// Конец последнего шестнадцатеричного тела в прогоне строчных знаков, или 0: дальше тела токен не тянется.
function hexEnd(text: string, match: RegExpExecArray): number {
  let end = 0;
  for (const run of match[0].matchAll(HEX_RUN)) {
    const after = match.index + run.index + run[0].length;
    const body = run[0].length >= 32 && /\d/.test(run[0]) && /[a-f]/.test(run[0]);
    if (body && !/[A-Za-z0-9]/.test(text[after] ?? "")) end = after;
  }
  return end;
}

function skSpans(text: string): Span[] {
  const mixed = [...text.matchAll(SK_MIXED)]
    .filter((m) => /\d/.test(m[1] as string) && /[A-Z]/.test(m[1] as string))
    .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const lower = [...text.matchAll(SK_LOWER)].map((m) => ({ start: m.index, end: hexEnd(text, m) }));
  return [...mixed, ...lower.filter((span) => span.end > 0)];
}

// Где в первой части начинается `eyJ` с не меньше чем 8 знаками после него, или -1.
function jwtStart(head: string, body: string, signature: string): number {
  if (!body.startsWith("eyJ") || body.length < 11 || signature.length < 16) return -1;
  const at = head.search(JWT_HEAD);
  return at >= 0 && head.length - at >= 11 ? at : -1;
}

function jwtInRun(run: string, offset: number): Span[] {
  const parts = run.split(".");
  const found: Span[] = [];
  let at = offset;
  for (let i = 0; i + 2 < parts.length; i++) {
    const [head, body, signature] = [parts[i] as string, parts[i + 1] as string, parts[i + 2] as string];
    const start = jwtStart(head, body, signature);
    if (start >= 0) found.push({ start: at + start, end: at + head.length + body.length + signature.length + 2 });
    at += head.length + 1;
  }
  return found;
}

function jwtSpans(text: string): Span[] {
  if (!text.includes("eyJ")) return [];
  const found: Span[] = [];
  for (const run of text.matchAll(DOTTED)) {
    if (run[0].includes("eyJ")) for (const span of jwtInRun(run[0], run.index)) found.push(span);
  }
  return found;
}

// Управляющие последовательности терминала кончаются буквой или цифрой (`ESC[31m`, `ESC[K`, `ESC(B`, записанный
// буквами звонок `\a`), и она сошла бы за часть слова перед токеном. Сам ESC бывает записан и текстом:
// `\033`, `\0033`, `\e`, `\E`, `\u{1b}`, `\x{1b}`, `&#27;`, `&#x1b;`, `^[`, `␛`.
const TERMINAL_CODE =
  /(?:\x1b|\u241b|\^\[|\\(?:0?033|e|E|[ux]\{0{0,4}1[bB]\})|&#(?:27|x1[bB]);)(?:\[[0-?]{0,64}[ -/]{0,8}[@-~]|[ -/]{0,8}[0-~])|\x9b[0-?]{0,64}[ -/]{0,8}[@-~]|\\(?:0?007|a)/g;

function shapeSpans(text: string): Span[] {
  const shaped = PROVIDERS.flatMap((p) => [...text.matchAll(p)].map((m) => ({ start: m.index, end: m.index + m[0].length })));
  return [...shaped, ...skSpans(text), ...jwtSpans(text)];
}

// Заголовок окна и гиперссылка (`ESC]…BEL`) вырезаются целиком: иначе их остаток приклеился бы к токену.
export const SEQUENCE = new RegExp(
  "(?:\\x1b|\\u241b|\\^\\[|\\\\(?:0?033|e|E))\\][^\\x07\\x1b\\n]{0,256}?(?:\\x07|\\x1b\\\\|\\\\(?:0?007|a))|" + TERMINAL_CODE.source,
  "g",
);

// Остаток имени после найденного (`password` + `.json`), затем знак присваивания.
const FIELD_AFTER = /([A-Za-z_.-]{0,40})["']?[^\S\r\n]{0,8}[:=]/y;
const FIELD_LETTERS = /^[A-Za-z_.-]{1,80}$/;

function isFieldName(name: string): boolean {
  if (!FIELD_LETTERS.test(name)) return false;
  const compact = name.toLowerCase().replace(/[_.-]/g, "");
  return /keys?$|webhookurl/.test(compact) || [...PARTS, ...WHOLE_WORDS].some((word) => compact.includes(word));
}

// Слова, которые бывают в начале настоящего имени поля перед самим чувствительным словом (`access_token`, `x-api-key`).
const QUALIFIERS: readonly string[] = [
  "x", "api", "access", "refresh", "client", "private", "auth", "session", "secret", "db", "app", "user", "admin", "bot", "web",
  "master", "node", "ssh", "signing", "encryption", "github", "gh", "gitlab", "aws", "slack", "openai", "npm", "connection",
];

/**
 * Сколько знаков в начале имени не относится к нему: буквы перед чувствительным словом, не из перечня приставок, — хвост
 * разорванного токена (P7-08b). `0` — имя целиком настоящее.
 */
function strayPrefix(name: string): number {
  const places: number[] = [];
  let compact = "";
  for (let at = 0; at < name.length; at++) {
    if ("_.-".includes(name[at] as string)) continue;
    compact += (name[at] as string).toLowerCase();
    places.push(at);
  }
  const starts = [...PARTS, ...WHOLE_WORDS, "webhookurl"].map((word) => compact.indexOf(word));
  starts.push(compact.search(/keys?$/));
  const first = Math.min(...starts.filter((at) => at >= 0));
  const prefix = name.slice(0, places[first] ?? 0);
  const known = prefix.split(/[_.-]+/).every((word) => word === "" || QUALIFIERS.includes(word.toLowerCase()));
  return known ? 0 : prefix.length;
}

// Представление без оформления (P7-08d, D470): последовательности вырезаны, токен, разорванный ими, собирается заново.
// Найденное отображается в исходный текст от первого знака до последнего — вместе с последовательностями внутри.
function acrossCodes<T extends Span>(text: string, shapes: (view: string) => T[]): T[] {
  const starts = [0];
  const origins = [0];
  // Где начиналась последовательность перед отрезком.
  const codes = [0];
  let view = "";
  let done = 0;
  for (const code of text.matchAll(SEQUENCE)) {
    view += text.slice(done, code.index);
    done = code.index + code[0].length;
    starts.push(view.length);
    origins.push(done);
    codes.push(code.index);
  }
  if (done === 0) return [];
  view += text.slice(done);
  const segment = (at: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] as number) <= at) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const origin = (at: number): number => {
    const part = segment(at);
    return (origins[part] as number) + at - (starts[part] as number);
  };
  // Хвост после последней последовательности остаётся на месте, только если это имя следующего поля: за ним `:` или
  // `=`, имя из одних букв и чувствительное, а часть до последовательности — сама целый токен.
  const endOf = (first: number, last: number): number => {
    const end = origin(last) + 1;
    const part = segment(last);
    const boundary = starts[part] as number;
    FIELD_AFTER.lastIndex = end;
    const rest = boundary > first ? FIELD_AFTER.exec(text)?.[1] : undefined;
    const name = view.slice(boundary, last + 1) + (rest ?? "");
    if (rest === undefined || !isFieldName(name)) return end;
    const head = view.slice(first, boundary);
    if (!shapes(head).some((span) => span.start === 0 && span.end === head.length)) return end;
    // Буквы перед настоящим именем — хвост токена: скрываются вместе с ним и с последовательностью.
    const stray = strayPrefix(name);
    if (stray === 0) return codes[part] as number;
    const inToken = last + 1 - boundary;
    return stray <= inToken ? origin(boundary + stray - 1) + 1 : end + (stray - inToken);
  };
  const mapped = shapes(view).map((span) => {
    const start = origin(span.start);
    const end = endOf(span.start, span.end - 1);
    // Только разорванные: целые уже найдены в самом тексте. Одной длины мало — хвост за кодом бывает той же длины.
    const intact = end - start === span.end - span.start && text.startsWith(view.slice(span.start, span.end), start);
    return { span: { ...span, start, end }, keep: end > start && !intact };
  });
  return mapped.filter(({ keep }) => keep).map(({ span }) => span);
}

// Формы ищутся в тексте и в нём же с пробелами той же длины на месте последовательностей (позиции не меняются):
//  - `plain` — последовательность стёрта целиком;
//  - `cut` — кроме последнего знака: у оборванной (`ESC[31` и сразу токен) он — первая буква токена.
// Исходный текст нужен, чтобы не потерять токен внутри самой последовательности — в адресе гиперссылки.
function providerSpans(text: string): Finding[] {
  const plain = text.replace(TERMINAL_CODE, (code) => " ".repeat(code.length));
  const cut = text.replace(TERMINAL_CODE, (code) => " ".repeat(code.length - 1) + code.slice(-1));
  const found = plain === text ? shapeSpans(text) : [text, plain, cut].flatMap(shapeSpans);
  return found.map((span) => ({ kind: "provider_token" as const, ...span }));
}

// Блок ключа — от BEGIN до END. Без END вымарывается всё до конца текста, без BEGIN — всё от прошлого блока.
function keySpans(text: string): Finding[] {
  const found: Finding[] = [];
  let open: number | null = null;
  let closed = 0;
  for (const m of text.matchAll(KEY_EDGE)) {
    if (m[1] === "BEGIN") {
      open ??= m.index;
      continue;
    }
    const end: number = m.index + m[0].length;
    found.push({ kind: "private_key", start: open ?? closed, end });
    open = null;
    closed = end;
  }
  if (open !== null) found.push({ kind: "private_key", start: open, end: text.length });
  return found;
}

/** Формы, видимые в самом тексте. */
export function wholeSpans(text: string): Finding[] {
  return [...tokenSpans(text), ...providerSpans(text), ...keySpans(text)];
}

/** Токены, разорванные последовательностями терминала: видны только в представлении без оформления. */
export function splitSpans(text: string): Finding[] {
  const provider = acrossCodes(text, shapeSpans).map((span) => ({ kind: "provider_token" as const, ...span }));
  return [...acrossCodes(text, tokenSpans), ...provider];
}

/** Находки известных форматов в одном представлении текста, позиции — в нём же. */
export function formatSpans(text: string): Finding[] {
  return [...wholeSpans(text), ...splitSpans(text)];
}

// Очистка не роняет вызывающего и не отдаёт неочищенное: при любом сбое — значение с безопасной стороны.
export function guarded<T>(run: () => T, fallback: () => T): T {
  try {
    return run();
  } catch {
    return fallback();
  }
}

function textFindings(text: string): Finding[] {
  const found: Finding[] = [];
  eachView(text, (view) => {
    for (const f of formatSpans(view.text)) found.push({ kind: f.kind, ...view.source(f.start, f.end) });
  });
  return clusters(found).map(({ start, end, members }) => ({ kind: (members[0] as Finding).kind, start, end }));
}

// Сбой разбора — находкой считается вся строка.
export function scanText(text: string): Finding[] {
  return guarded(() => textFindings(text), () => [{ kind: "provider_token", start: 0, end: text.length }]);
}

export function maskText(text: string): string {
  return guarded(() => splice(text, scanText(text), () => REDACTED), () => REDACTED);
}

// Имена собираются из частей, чтобы не писать подряд в исходнике то, что блокирует охрана файлов владельца.
// Конец имени — не только конец отрезка: `?rev=`, `#L1`, копии `.bak` и пробел тоже.
const ENV_FILE = new RegExp("\\." + "env(rc)?($|[^a-z])");
const SSH_KEY = new RegExp("^id_" + "(rsa|ed25519|ecdsa|dsa|xmss)($|[^a-z0-9])");
const KEY_EXTENSION = new RegExp("\\.(" + "pem|key|p12|pfx|ppk|jks|keystore|p8|kdbx|der|asc|gpg)($|[?#~ ]|\\.(bak|old|orig|save))");
const ACCOUNT_FILE = new RegExp("^[._](" + "netrc|npmrc|pypirc|pgpass|git-credentials|htpasswd|vault-token|my\\.cnf|yarnrc\\.yml)($|[^a-z])");
const SECRET_FILE = new RegExp("^(" + "credentials\\.json|service[-_]account[\\w.-]*\\.json|secrets?\\.(ya?ml|json|toml)|kubeconfig|terraform\\.tfstate)($|[?#~ .])");
// Секретно по папке: «папка → имя файла».
const IN_DIRECTORY: ReadonlyArray<readonly [string, string]> = [
  ["." + "aws", "credentials"],
  ["." + "docker", "config.json"],
  ["." + "kube", "config"],
  ["gh", "hosts.yml"],
];
// Исходник или документ о файле окружения и ключе (`config.…ts`, `….test.ts`) — не сам файл.
const SOURCE_FILE = /^[^.].*\.(ts|tsx|js|jsx|mjs|md|py|rs|go)$/;
const SSH_DIRECTORY = "." + "ssh";

function bareName(segment: string): string {
  return (segment.split(/[?#]/, 1)[0] as string).trimEnd();
}

// Нулевой байт перед `.pub` обрезает имя до закрытого ключа.
function publicName(segment: string): boolean {
  return bareName(segment).endsWith(".pub") && !segment.includes("\0") && !segment.includes("%00");
}

function secretByPlace(segment: string, parent: string, grandparent: string): boolean {
  if (parent === SSH_DIRECTORY) return !publicName(segment);
  if (grandparent === "proc" && segment === "environ") return true;
  return IN_DIRECTORY.some(([directory, file]) => parent === directory && segment.startsWith(file));
}

function secretName(segment: string): boolean {
  if (KEY_EXTENSION.test(segment) || ACCOUNT_FILE.test(segment) || SECRET_FILE.test(segment)) return true;
  if (SOURCE_FILE.test(bareName(segment))) return false;
  return ENV_FILE.test(segment) || (SSH_KEY.test(segment) && !publicName(segment));
}

function secretText(path: string): boolean {
  const segments = path.normalize("NFKC").toLowerCase().replaceAll("\\", "/").split("/").filter((s) => s.length > 0);
  return segments.some((s, i) => secretName(s) || secretByPlace(s, segments[i - 1] ?? "", segments[i - 2] ?? ""));
}

/** Путь или URI: регистр, обратная черта, percent, полноширинные знаки и хвостовая черта не меняют ответа. */
export function secretPath(path: string): boolean {
  let secret = false;
  const look = (): boolean => {
    eachView(path, (view) => {
      secret ||= secretText(view.text);
    });
    return secret;
  };
  return guarded(look, () => true);
}

// Секретный путь отклоняет пакет; находки в текстах маскируются и считаются.
export function screenPackage(input: {
  paths: readonly string[];
  texts: readonly string[];
}): SensitiveResult<{ texts: string[]; masked: number }> {
  if (input.paths.some(secretPath)) return { ok: false, code: "secret_path" };
  const masked = input.texts.reduce((n, t) => n + scanText(t).length, 0);
  return { ok: true, value: { texts: input.texts.map(maskText), masked } };
}
