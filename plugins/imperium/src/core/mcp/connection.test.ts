// P6A-05, пункты (6), (6а), (7) и D508: форма и назначение подключения. Литералы — из карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOSED_CLASSIFIER, registerConnection, type ConnectionInput, type ConnectionStore, type DescriptorClass } from "./connection.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { TOOL_GRANT_STALE_MIGRATION } from "../storage/migrations/0321-tool-grant-stale.ts";
import { expectLinearGrowth, filled, HANG_MS } from "../../../tests/support/p7-growth.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";

// Выпущенные миграции до 0321. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0321.
const BEFORE_0321 = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010", "0301", "0097", "0402"].includes(d.logical));

const CMD = { journal: "command" } as const;
const DIRECT = { journal: "direct" } as const;
const WORKER = (): DescriptorClass => "worker_mcp";

const stdio = (over: Record<string, unknown> = {}, top: Partial<ConnectionInput> = {}): ConnectionInput => ({
  id: "conn-1", name: "worker", transport: "stdio",
  descriptor: { executable: "/usr/bin/node", args_template: ["server.js"], env_allowlist: [], ...over },
  credential_ref: "github_token", owner_scope: "node-1", ...top,
});
const http = (url: string, top: Partial<ConnectionInput> = {}): ConnectionInput => ({
  id: "conn-2", name: "remote", transport: "streamable_http", descriptor: { base_url: url }, credential_ref: null, owner_scope: "node-1", ...top,
});

function store() {
  const rows: ConnectionInput[] = [];
  const s: ConnectionStore = { insert: (row) => void rows.push(row) };
  return { rows, s };
}
const codeOf = (r: ReturnType<typeof registerConnection>): string | undefined => (r.ok ? undefined : r.error.code);
const fieldOf = (r: ReturnType<typeof registerConnection>): string | undefined => (r.ok ? undefined : r.error.params.field);
const accepted = (input: ConnectionInput): boolean => {
  const s = store();
  return registerConnection(input, WORKER, s.s, CMD).ok;
};

describe("(7) назначение: двойник классификатора", () => {
  it("bb_control — forbidden_connection_kind с kind, строк 0", () => {
    const s = store();
    const r = registerConnection(stdio(), () => "bb_control", s.s, CMD);
    expect(r).toEqual({ ok: false, error: { code: "forbidden_connection_kind", params: { kind: "bb_control" }, message: expect.any(String) } });
    expect(s.rows).toHaveLength(0);
  });

  it("unknown — то же с unknown, строк 0", () => {
    const s = store();
    expect(registerConnection(stdio(), () => "unknown", s.s, CMD)).toMatchObject({ error: { code: "forbidden_connection_kind", params: { kind: "unknown" } } });
    expect(s.rows).toHaveLength(0);
  });

  it("worker_mcp — принято, строка 1", () => {
    const s = store();
    expect(registerConnection(stdio(), WORKER, s.s, CMD).ok).toBe(true);
    expect(s.rows).toHaveLength(1);
  });

  it("имя worker с классом bb_control — отказ; имя bb--mcp с классом worker_mcp — принято", () => {
    const s = store();
    expect(registerConnection(stdio({}, { name: "worker" }), () => "bb_control", s.s, CMD).ok).toBe(false);
    expect(registerConnection(stdio({}, { name: "bb--mcp" }), WORKER, s.s, CMD).ok).toBe(true);
    expect(s.rows).toHaveLength(1);
  });

  it("закрытый вариант композиции: любой дескриптор — unknown, строк 0", () => {
    const s = store();
    expect(registerConnection(stdio(), CLOSED_CLASSIFIER, s.s, CMD)).toMatchObject({ error: { code: "forbidden_connection_kind", params: { kind: "unknown" } } });
    expect(registerConnection(http("https://mcp.example/api"), CLOSED_CLASSIFIER, s.s, CMD).ok).toBe(false);
    expect(s.rows).toHaveLength(0);
  });
});

describe("(6) реестр без секретов (закрытая форма, D502)", () => {
  it("лишнее поле headers — connection_invalid с именем поля", () => {
    const r = registerConnection({ ...stdio(), headers: { Authorization: "Bearer s3cr3t" } } as unknown as ConnectionInput, WORKER, store().s, CMD);
    expect(codeOf(r)).toBe("connection_invalid");
    expect(fieldOf(r)).toBe("record");
    expect(JSON.stringify(r)).not.toContain("s3cr3t");
  });

  it("лишний ключ дескриптора env — connection_invalid", () => {
    expect(codeOf(registerConnection(stdio({ env: { A: "1" } }), WORKER, store().s, CMD))).toBe("connection_invalid");
  });

  it("credential_ref: Sk-ABC — connection_invalid; github.token — connection_invalid; github_token — принято", () => {
    expect(codeOf(registerConnection(stdio({}, { credential_ref: "Sk-ABC" }), WORKER, store().s, CMD))).toBe("connection_invalid");
    expect(codeOf(registerConnection(stdio({}, { credential_ref: "github.token" }), WORKER, store().s, CMD))).toBe("connection_invalid");
    expect(accepted(stdio({}, { credential_ref: "github_token" }))).toBe(true);
  });

  it("D508: _token — connection_invalid; 7zip-key и 64 знака — принято; 65 знаков — connection_invalid", () => {
    expect(codeOf(registerConnection(stdio({}, { credential_ref: "_token" }), WORKER, store().s, CMD))).toBe("connection_invalid");
    expect(accepted(stdio({}, { credential_ref: "7zip-key" }))).toBe(true);
    expect(accepted(stdio({}, { credential_ref: "a".repeat(64) }))).toBe(true);
    expect(codeOf(registerConnection(stdio({}, { credential_ref: "a".repeat(65) }), WORKER, store().s, CMD))).toBe("connection_invalid");
  });

  it("base_url с user:pass, с ?query, с #fragment — connection_secret_forbidden; без них — принято", () => {
    expect(codeOf(registerConnection(http("https://user:s3cr3t@mcp.example/api"), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(codeOf(registerConnection(http("https://mcp.example/api?token=s3cr3t"), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(codeOf(registerConnection(http("https://mcp.example/api#s3cr3t"), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(accepted(http("https://mcp.example/api"))).toBe(true);
  });

  it("env_allowlist: API_TOKEN=s3cr3t — отказ; [API_TOKEN] — принято", () => {
    expect(codeOf(registerConnection(stdio({ env_allowlist: ["API_TOKEN=s3cr3t"] }), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(accepted(stdio({ env_allowlist: ["API_TOKEN"] }))).toBe(true);
  });

  it("args_template: --token=s3cr3t, [--api-key, s3cr3t], --Auth-Token=…, Bearer … — отказ; --max-tokens=5 и порт — принято", () => {
    expect(codeOf(registerConnection(stdio({ args_template: ["--token=s3cr3t"] }), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(codeOf(registerConnection(stdio({ args_template: ["--api-key", "s3cr3t"] }), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(codeOf(registerConnection(stdio({ args_template: ["--Auth-Token=s3cr3t"] }), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(codeOf(registerConnection(stdio({ args_template: ["Bearer s3cr3t"] }), WORKER, store().s, CMD))).toBe("connection_secret_forbidden");
    expect(accepted(stdio({ args_template: ["--max-tokens=5"] }))).toBe(true);
    expect(accepted(stdio({ args_template: ["server.js", "--port=8080"] }))).toBe(true);
  });

  it("отказ несёт только имя поля: значение секрета в params и message не попадает", () => {
    const r = registerConnection(stdio({ args_template: ["--token=s3cr3t"] }), WORKER, store().s, CMD);
    expect(JSON.stringify(r)).not.toContain("s3cr3t");
    expect(fieldOf(r)).toBe("descriptor.args_template.0");
  });

  describe("известные ограничения: формой не ловится (указано в отчёте)", () => {
    it("секрет отдельным элементом после безобидного флага — принято", () => {
      expect(accepted(stdio({ args_template: ["--foo", "s3cr3t"] }))).toBe(true);
    });
    it("секрет в пути base_url — принято", () => {
      expect(accepted(http("https://mcp.example/s3cr3t/api"))).toBe(true);
    });
    it("секрет в имени переменной окружения — принято", () => {
      expect(accepted(stdio({ env_allowlist: ["SK_LIVE_51ABCDEF"] }))).toBe(true);
    });
  });
});

describe("(6а) запись реестра только командой", () => {
  let st: TestStorage;
  beforeEach(() => {
    st = createTestStorage();
    const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...BEFORE_0321, TOOL_GRANT_STALE_MIGRATION], now: () => 0 });
    if (!r.ok) throw new Error("migration fixture failed");
  });
  afterEach(() => st.close());

  const dbStore = (): ConnectionStore => ({
    insert: (row) => {
      st.port.run(
        "INSERT INTO mcp_connection (id, name, description, transport, descriptor_json, credential_ref, auth_json, protocol_version_pinned, owner_scope, rev, created_at, updated_at, created_by) VALUES (?, ?, NULL, ?, ?, ?, NULL, NULL, ?, 1, 0, 0, 'owner')",
        [row.id, row.name, row.transport, JSON.stringify(row.descriptor), row.credential_ref ?? null, row.owner_scope ?? null],
      );
    },
  });
  const count = (sql: string) => st.port.get<{ n: number }>(sql)?.n ?? 0;

  it("без признака команды — mcp_write_requires_command, строк 0, событий 0", () => {
    const r = registerConnection(stdio(), WORKER, dbStore(), DIRECT);
    expect(codeOf(r)).toBe("mcp_write_requires_command");
    expect(count("SELECT COUNT(*) AS n FROM mcp_connection")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM event")).toBe(0);
  });

  it("с признаком команды — строка есть, событий от функции 0 (событие пишет execute)", () => {
    const r = registerConnection(stdio(), WORKER, dbStore(), CMD);
    expect(r.ok).toBe(true);
    expect(count("SELECT COUNT(*) AS n FROM mcp_connection")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM event")).toBe(0);
  });

  it("отказ формы из БД-хранилища — строк 0", () => {
    registerConnection(stdio({ args_template: ["--token=s3cr3t"] }), WORKER, dbStore(), CMD);
    expect(count("SELECT COUNT(*) AS n FROM mcp_connection")).toBe(0);
  });
});

// T1336-r1 (ревью RETURN): значения полей, имена лишних полей, обходы, null, URL.
describe("T1336-r1: значения полей записи — закрытые перечни или формат карточки", () => {
  const SECRET = "s3cr3t";
  const bad = (over: Partial<ConnectionInput>) => codeOf(registerConnection({ ...stdio(), ...over } as ConnectionInput, WORKER, store().s, CMD));
  const httpWith = (over: Record<string, unknown>, top: Partial<ConnectionInput> = {}) => ({
    ...http("https://mcp.example/api", top), descriptor: { base_url: "https://mcp.example/api", ...over },
  }) as ConnectionInput;

  it("auth с секретом — connection_invalid; значения из schema.md §4 — принято", () => {
    expect(bad({ auth: { token: SECRET } })).toBe("connection_invalid");
    expect(bad({ auth: { oauth: { client_secret: SECRET } } })).toBe("connection_invalid");
    expect(bad({ auth: `Bearer ${SECRET}` })).toBe("connection_invalid");
    expect(accepted({ ...stdio(), auth: "none" })).toBe(true);
    expect(accepted({ ...stdio(), auth: "credential_ref" })).toBe(true);
    expect(accepted({ ...stdio(), auth: { oauth: { scopes: ["read"], flow: "auth_code_pkce" } } })).toBe(true);
  });

  it("tls, redirects, network_policy_ref, owner_scope, протокол, описание — только допустимые значения", () => {
    expect(codeOf(registerConnection(httpWith({ tls: { key: SECRET } }), WORKER, store().s, CMD))).toBe("connection_invalid");
    expect(codeOf(registerConnection(httpWith({ tls: "verify" }), WORKER, store().s, CMD))).toBeUndefined();
    expect(codeOf(registerConnection(httpWith({ redirects: "follow" }), WORKER, store().s, CMD))).toBe("connection_invalid");
    expect(codeOf(registerConnection(httpWith({ network_policy_ref: { headers: { Authorization: SECRET } } }), WORKER, store().s, CMD))).toBe("connection_invalid");
    expect(bad({ owner_scope: { token: SECRET } as unknown as string })).toBe("connection_invalid");
    expect(bad({ protocol_version_pinned: { token: SECRET } as unknown as string })).toBe("connection_invalid");
    expect(bad({ description: { token: SECRET } as unknown as string })).toBe("connection_invalid");
    expect(bad({ name: { token: SECRET } as unknown as string })).toBe("connection_invalid");
  });

  it("обязательные поля id, name, executable — отсутствие отказ connection_invalid", () => {
    expect(bad({ id: undefined as unknown as string })).toBe("connection_invalid");
    expect(bad({ name: "" })).toBe("connection_invalid");
    expect(bad({ descriptor: { args_template: [], env_allowlist: [] } })).toBe("connection_invalid");
  });

  it("executable и cwd — абсолютный путь без знаков запроса и пробелов; значение-объект отказ", () => {
    expect(bad({ descriptor: { executable: { token: SECRET }, args_template: [], env_allowlist: [] } as unknown as ConnectionInput["descriptor"] })).toBe("connection_invalid");
    expect(bad({ descriptor: { executable: "node", args_template: [], env_allowlist: [] } })).toBe("connection_invalid");
    expect(bad({ descriptor: { executable: "/usr/bin/node?token=s3cr3t", args_template: [], env_allowlist: [] } })).toBe("connection_invalid");
  });
});

describe("T1336-r1: имя лишнего поля не выводится в отказ", () => {
  it("лишний ключ записи — params.field не содержит имени поля; строк 0", () => {
    const s = store();
    const r = registerConnection({ ...stdio(), headers: { Authorization: "s3cr3t" } } as unknown as ConnectionInput, WORKER, s.s, CMD);
    expect(codeOf(r)).toBe("connection_invalid");
    expect(JSON.stringify(r)).not.toContain("headers");
    expect(JSON.stringify(r)).not.toContain("Authorization");
    expect(s.rows).toHaveLength(0);
  });

  it("лишний ключ дескриптора — имя ключа не выводится", () => {
    const r = registerConnection(stdio({ env: { SECRET_KEY_NAME: "s3cr3t" } }), WORKER, store().s, CMD);
    expect(codeOf(r)).toBe("connection_invalid");
    expect(JSON.stringify(r)).not.toContain("SECRET_KEY_NAME");
  });
});

describe("T1336-r1: обходы args_template — закрыты по шаблону карточки", () => {
  const forbidden = (args: string[]) => codeOf(registerConnection(stdio({ args_template: args }), WORKER, store().s, CMD));
  it("перевод строки в значении флага — отказ", () => {
    expect(forbidden(["--token=a\nb"])).toBe("connection_secret_forbidden");
  });
  it("token= без дефиса, API_KEY=…, --accessToken= — отказ", () => {
    expect(forbidden(["token=s3cr3t"])).toBe("connection_secret_forbidden");
    expect(forbidden(["API_KEY=s3cr3t"])).toBe("connection_secret_forbidden");
    expect(forbidden(["--accessToken=s3cr3t"])).toBe("connection_secret_forbidden");
  });
  it("bearer строчными — отказ; Authorization: внутри элемента — отказ; DSN с паролем — отказ", () => {
    expect(forbidden(["bearer s3cr3t"])).toBe("connection_secret_forbidden");
    expect(forbidden(["--header=Authorization: Bearer s3cr3t"])).toBe("connection_secret_forbidden");
    expect(forbidden(["postgres://u:s3cr3t@db.example/app"])).toBe("connection_secret_forbidden");
  });
  it("безобидные флаги с похожими именами — принято", () => {
    expect(forbidden(["--max-tokens=5"])).toBeUndefined();
    expect(forbidden(["--tokenizer=bpe"])).toBeUndefined();
    expect(forbidden(["--port=8080"])).toBeUndefined();
  });
  it("прежнее известное ограничение «--header, Authorization:» закрыто: отказ", () => {
    expect(forbidden(["--header", "Authorization: s3cr3t"])).toBe("connection_secret_forbidden");
  });
});

describe("T1336-r1: null и пустой вход — connection_invalid, без исключения", () => {
  it("вход null — connection_invalid, строк 0", () => {
    const s = store();
    expect(codeOf(registerConnection(null as unknown as ConnectionInput, WORKER, s.s, CMD))).toBe("connection_invalid");
    expect(s.rows).toHaveLength(0);
  });
  it("дескриптор null — connection_invalid", () => {
    expect(codeOf(registerConnection({ ...stdio(), descriptor: null } as unknown as ConnectionInput, WORKER, store().s, CMD))).toBe("connection_invalid");
  });
});

describe("T1336-r1: base_url строго ASCII и по формату", () => {
  it("полноширинная ＠, пробел, перевод строки — connection_invalid", () => {
    const h = (url: string) => codeOf(registerConnection(http(url), WORKER, store().s, CMD));
    expect(h("https://u：p＠mcp.example/api")).toBe("connection_invalid");
    expect(h("https://mcp.example/a pi")).toBe("connection_invalid");
    expect(h("https://mcp.example/a\npi")).toBe("connection_invalid");
    expect(h("https://mcp.example:8443/api")).toBeUndefined();
  });
});

describe("T1336-r1: мутации выживали — http-ветка и лишний ключ http", () => {
  it("credential_ref у http: Sk-ABC — connection_invalid", () => {
    expect(codeOf(registerConnection(http("https://mcp.example/api", { credential_ref: "Sk-ABC" }), WORKER, store().s, CMD))).toBe("connection_invalid");
  });
  it("лишний ключ дескриптора http (headers) — connection_invalid", () => {
    expect(codeOf(registerConnection({ ...http("https://mcp.example/api"), descriptor: { base_url: "https://mcp.example/api", headers: {} } } as ConnectionInput, WORKER, store().s, CMD))).toBe("connection_invalid");
  });
});

// T1386 (ревью T1336-r2): выжившие мутации, рост DSN_PASSWORD, формат base_url.
describe("T1386: проверки, не удержанные тестами", () => {
  const code = (input: ConnectionInput) => codeOf(registerConnection(input, WORKER, store().s, CMD));
  const oauth = { flow: "auth_code_pkce", issuer: "https://auth.example", scopes: ["read"] };
  const withAuth = (auth: unknown) => code(stdio({}, { auth }));

  it("oauth целиком — принято", () => expect(withAuth({ oauth })).toBeUndefined());

  it("лишний ключ внутри oauth и рядом с oauth — connection_invalid", () => {
    expect(withAuth({ oauth: { ...oauth, client_secret: "s3cr3t" } })).toBe("connection_invalid");
    expect(withAuth({ oauth, token: "s3cr3t" })).toBe("connection_invalid");
  });

  it.each(["not-a-url", "https://u:s3cr3t@auth.example", "https://-/", "https://auth.example:99999", 5])(
    "issuer %j — connection_invalid", (issuer) => {
      expect(withAuth({ oauth: { ...oauth, issuer } })).toBe("connection_invalid");
    });

  it("cwd и expected_hash проверяются каждый сам по себе", () => {
    const hash = "a".repeat(64);
    expect(code(stdio({ cwd: "/srv/app", expected_hash: hash }))).toBeUndefined();
    expect(code(stdio({ cwd: "relative/dir", expected_hash: hash }))).toBe("connection_invalid");
    expect(code(stdio({ cwd: "/srv/app", expected_hash: "abc" }))).toBe("connection_invalid");
  });

  it.each(["a\u0000b", "a\u0001b", "a\u001bb", "a\u007fb"])("управляющий знак в аргументе %j — connection_invalid", (arg) => {
    expect(code(stdio({ args_template: [arg] }))).toBe("connection_invalid");
  });
});

describe("T1386: URL с паролем в аргументе", () => {
  const run = (arg: string) => codeOf(registerConnection(stdio({ args_template: [arg] }), WORKER, store().s, CMD));

  it("пустое имя пользователя — тоже пароль", () => {
    expect(run("redis://:s3cr3t@db.example")).toBe("connection_secret_forbidden");
    expect(run("postgres://u:pa:ss@db.example/app")).toBe("connection_secret_forbidden");
  });

  it("порт и почта без пароля — принято", () => {
    expect(run("redis://db.example:6379/0")).toBeUndefined();
    expect(run("--url=https://db.example:8080/a@b")).toBeUndefined();
  });

  it("время растёт линейно по числу «a:» без знака @", { timeout: HANG_MS }, () => {
    expectLinearGrowth((size) => {
      const input = stdio({ args_template: ["://" + filled("a:", size)] });
      return () => void run((input.descriptor.args_template as string[])[0]!);
    }, { sizes: [8_192, 16_384, 32_768, 65_536] });
  });
});

describe("T1386: host и порт base_url", () => {
  const h = (url: string) => codeOf(registerConnection(http(url), WORKER, store().s, CMD));

  it.each(["https://-/", "https://a..b/", "https://.a.example/", "https://-a.example/", "https://a-.example/",
    "https://a.example:99999/", "https://a.example:65536/", "https://./"])("%s — connection_invalid", (url) => {
    expect(h(url)).toBe("connection_invalid");
  });

  it.each(["https://a.example:65535/api", "https://127.0.0.1:8080/", "http://localhost", "https://a--b.example./x",
    "https://xn--e1afmkfd.example/"])("%s — принято", (url) => expect(h(url)).toBeUndefined());

  it("время разбора метки host растёт линейно", { timeout: HANG_MS }, () => {
    // Вход проходит формат адреса и отвергается только меткой: она кончается дефисом (размеры чётные).
    expectLinearGrowth((size) => {
      const url = `https://${filled("a-", size)}/`;
      return () => void h(url);
    });
  });
});

describe("T1386-r1: scopes, flow и порядок проверок", () => {
  const field = (input: ConnectionInput) => fieldOf(registerConnection(input, WORKER, store().s, CMD));
  const oauth = (over: Record<string, unknown>) => stdio({}, { auth: { oauth: { flow: "auth_code_pkce", ...over } } });

  it.each([["пробел внутри", ["read all"]], ["не строка", [5]], ["не массив", "read"], ["пустая строка", [""]]])(
    "scopes: %s — auth.oauth.scopes", (_name, scopes) => {
      expect(field(oauth({ scopes }))).toBe("auth.oauth.scopes");
    });

  it.each(["implicit", "client_credentials", "", undefined])("flow %j — auth.oauth", (flow) => {
    expect(field(oauth({ flow }))).toBe("auth.oauth");
  });

  it("первым называется дескриптор транспорта, затем credential_ref, затем auth", () => {
    const badAuth = { token: "s3cr3t" };
    expect(field(stdio({ executable: "node" }, { auth: badAuth, credential_ref: "Sk-ABC" }))).toBe("descriptor.executable");
    expect(field(stdio({}, { auth: badAuth, credential_ref: "Sk-ABC" }))).toBe("credential_ref");
    expect(field(stdio({}, { auth: badAuth }))).toBe("auth");
  });
});
