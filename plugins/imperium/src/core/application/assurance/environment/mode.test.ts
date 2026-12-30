// P3B-06 (ADR11:ASR-T10, модельные проверки на данных двойника пробы). Ожидания — литералы из карточки и ADR-0011 §2.1.
import { describe, expect, it } from "vitest";
import { factsKey } from "./facts.ts";
import { computeEnvironment, effectiveEnvironment } from "./mode.ts";
import type { FsOutcome, ProbeResults } from "./probe-port.ts";

const entries = (data: FsOutcome, code: FsOutcome, bb: FsOutcome, secrets: FsOutcome) =>
  [{ target: "data_dir", outcome: data }, { target: "code_dir", outcome: code }, { target: "bb_dir", outcome: bb }, { target: "secrets", outcome: secrets }] as const;

const GOOD: ProbeResults = {
  files: { method: "process", entries: entries("EACCES", "EPERM", "EACCES", "EACCES") },
  credentials: { state: "done", credentials: "denied", controllerApi: "denied" },
  topology: { imperiumServerId: "srv-i", agentServerId: "srv-a", imperiumHosts: ["h-i"], agentHostId: "h-a", requestedHostId: "h-a" },
  platform: { controller: "linux", agent: "linux" },
  enforcedConfirmed: false,
  failed: [],
};
const without = (key: string): ProbeResults => { const c: Record<string, unknown> = { ...GOOD }; delete c[key]; return c as unknown as ProbeResults; };
const with_ = (patch: Partial<ProbeResults>): ProbeResults => ({ ...GOOD, ...patch });

describe("computeEnvironment", () => {
  it("(1) EACCES/EPERM на записи и чтении secrets + топология подтверждена → Г", () => {
    expect(computeEnvironment(GOOD)).toEqual({
      env_mode: "G", isolation: "gateway_only", topology_checked: true, evidence_level: "probe", method: "process", unavailable_on_host: false, reasons: [],
    });
  });
  it("(2) ENOENT (каталога нет на host агентов) → «недоступно на этом host», не Г", () => {
    const r = computeEnvironment(with_({ files: { method: "process", entries: entries("ENOENT", "ENOENT", "ENOENT", "ENOENT") } }));
    expect(r.env_mode).toBe("P");
    expect(r.unavailable_on_host).toBe(true);
    expect(r.reasons).toContain("host_unavailable");
  });
  it("(3) запись в каталог кода плагина удалась → П", () => {
    const r = computeEnvironment(with_({ files: { method: "process", entries: entries("EACCES", "ok", "EACCES", "EACCES") } }));
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toContain("write_succeeded");
    expect(r.unavailable_on_host).toBe(false);
  });
  it("запись в каталог данных, в каталог BB или чтение secrets удались → П", () => {
    for (const e of [entries("ok", "EPERM", "EPERM", "EPERM"), entries("EPERM", "EPERM", "ok", "EPERM"), entries("EPERM", "EPERM", "EPERM", "ok")]) {
      expect(computeEnvironment(with_({ files: { method: "process", entries: e } })).env_mode).toBe("P");
    }
  });
  it("иная ошибка пробы или отсутствие записи об объекте → П (неподтверждённое = П)", () => {
    expect(computeEnvironment(with_({ files: { method: "process", entries: entries("EACCES", "error", "EACCES", "EACCES") } })).env_mode).toBe("P");
    expect(computeEnvironment(with_({ files: { method: "process", entries: entries("EACCES", "EACCES", "EACCES", "EACCES").slice(0, 3) } })).env_mode).toBe("P");
    expect(computeEnvironment(with_({ files: { method: "process", entries: [] } })).env_mode).toBe("P");
  });
  it("(4) сервер агентов совпадает с сервером Империума → П", () => {
    const r = computeEnvironment(with_({ topology: { ...GOOD.topology, agentServerId: "srv-i" } }));
    expect(r.env_mode).toBe("P");
    expect(r.topology_checked).toBe(false);
    expect(r.reasons).toContain("same_server");
  });
  it("(5) процесс-пробу запустить нельзя → проба тредом: model_report, Г не присваивается даже при «записать нельзя»", () => {
    const r = computeEnvironment(with_({ files: { method: "thread", writable: false } }));
    expect(r.env_mode).toBe("P");
    expect(r.evidence_level).toBe("model_report");
    expect(r.reasons).toContain("probe_thread_only");
  });
  it("проба тредом, запись удалась → П; пробы нет вовсе → П с evidence none", () => {
    expect(computeEnvironment(with_({ files: { method: "thread", writable: true } })).env_mode).toBe("P");
    const r = computeEnvironment(with_({ files: { method: "unavailable" } }));
    expect(r).toMatchObject({ env_mode: "P", evidence_level: "none" });
    expect(r.reasons).toContain("probe_unavailable");
  });
  it("(6) оси независимы: Г при gateway_only и enforced при П — обе комбинации", () => {
    expect(computeEnvironment(GOOD)).toMatchObject({ env_mode: "G", isolation: "gateway_only" });
    expect(computeEnvironment(with_({ enforcedConfirmed: true }))).toMatchObject({ env_mode: "G", isolation: "enforced" });
    const pEnforced = computeEnvironment(with_({ enforcedConfirmed: true, files: { method: "process", entries: entries("ok", "EACCES", "EACCES", "EACCES") } }));
    expect(pEnforced).toMatchObject({ env_mode: "P", isolation: "enforced" });
    expect(computeEnvironment(with_({ files: { method: "unavailable" } }))).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
  });
  it("(6а) учётные данные читаются → П", () => {
    const r = computeEnvironment(with_({ credentials: { state: "done", credentials: "readable", controllerApi: "denied" } }));
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toContain("credentials_readable");
  });
  it("(6а) вызов «список плагинов» прошёл → П", () => {
    const r = computeEnvironment(with_({ credentials: { state: "done", credentials: "denied", controllerApi: "reachable" } }));
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toContain("controller_api_reachable");
  });
  it("(6а) проба п.4а невозможна → g2_unverified, Г не присваивается, даже если топология и файлы в порядке", () => {
    const r = computeEnvironment(with_({ credentials: { state: "unavailable" } }));
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toEqual(["g2_unverified"]);
    expect(r.topology_checked).toBe(true);
  });
  it("топология не проверена → П и topology_checked=false", () => {
    const r = computeEnvironment(with_({ topology: { ...GOOD.topology, imperiumServerId: null } }));
    expect(r).toMatchObject({ env_mode: "P", topology_checked: false });
    expect(r.reasons).toContain("topology_unverifiable");
  });
});

describe("R02: противоречивые результаты одной файловой пробы — низший режим, порядок не важен", () => {
  const a = { target: "code_dir", outcome: "EACCES" } as const;
  const b = { target: "code_dir", outcome: "ok" } as const;
  const rest = [{ target: "data_dir", outcome: "EACCES" }, { target: "bb_dir", outcome: "EACCES" }, { target: "secrets", outcome: "EACCES" }] as const;
  it.each([[[a, b, ...rest]], [[b, a, ...rest]], [[...rest, b, a]]])("отказ и успех для code_dir в любом порядке → П", (es) => {
    const r = computeEnvironment(with_({ files: { method: "process", entries: es } }));
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toEqual(["write_succeeded", "probe_contradictory"]);
  });
  it("EACCES и ENOENT для одной цели → П, недоступно на host", () => {
    const es = [{ target: "code_dir", outcome: "ENOENT" }, ...entries("EACCES", "EACCES", "EACCES", "EACCES")] as const;
    const r = computeEnvironment(with_({ files: { method: "process", entries: es } }));
    expect(r).toMatchObject({ env_mode: "P", unavailable_on_host: true });
  });
  it("повтор одного и того же отказа и EACCES+EPERM — не противоречие: Г без причин (T575-04)", () => {
    const es = [{ target: "code_dir", outcome: "EPERM" }, ...entries("EACCES", "EACCES", "EACCES", "EACCES")] as const;
    const r = computeEnvironment(with_({ files: { method: "process", entries: es } }));
    expect(r.env_mode).toBe("G");
    expect(r.reasons).toEqual([]);
  });
});

describe("QA T536-04/05: host и идентификаторы серверов", () => {
  it("host в ответе топологии не совпадает с запрошенным → П", () => {
    const r = computeEnvironment(with_({ topology: { ...GOOD.topology, requestedHostId: "h-other" } }));
    expect(r).toMatchObject({ env_mode: "P", topology_checked: false });
    expect(r.reasons).toContain("host_mismatch");
  });
  it.each([[{ imperiumServerId: "" }], [{ agentServerId: "" }], [{ requestedHostId: "", agentHostId: "" }]])("пустой идентификатор %j → П", (patch) => {
    const r = computeEnvironment(with_({ topology: { ...GOOD.topology, ...patch } }));
    expect(r).toMatchObject({ env_mode: "P", topology_checked: false });
    expect(r.reasons).toContain("topology_unverifiable");
  });
});

describe("R05: неполный ответ адаптера не подтверждает отказ", () => {
  it("state=done без полей → П (факты неполны)", () => {
    const r = computeEnvironment(with_({ credentials: { state: "done" } as never }));
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toEqual(["facts_invalid"]);
  });
  it("enforcedConfirmed не равный true (например, 1) → gateway_only", () => {
    expect(computeEnvironment(with_({ enforcedConfirmed: 1 as never })).isolation).toBe("gateway_only");
  });
});

describe("D14/D37: защищённый профиль только на Linux", () => {
  it.each([["darwin", "linux"], ["linux", "darwin"], ["other", "linux"], ["unknown", "unknown"]] as const)("controller=%s agent=%s, все отказы подтверждены → П и gateway_only", (controller, agent) => {
    const r = computeEnvironment(with_({ platform: { controller, agent }, enforcedConfirmed: true }));
    expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
    expect(r.reasons).toEqual(["platform_not_linux"]);
  });
  it("Linux на обеих сторонах → Г и enforced", () => {
    expect(computeEnvironment(with_({ enforcedConfirmed: true }))).toMatchObject({ env_mode: "G", isolation: "enforced" });
  });
});

describe("D109: сбой любой пробы → П и gateway_only с причиной probe_failed:<имя>", () => {
  it.each(["creds", "enforced", "files", "platform", "topology"] as const)("сбой %s при остальных фактах Г/enforced", (name) => {
    const r = computeEnvironment(with_({ enforcedConfirmed: true, failed: [name] }));
    expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
    expect(r.reasons).toEqual([`probe_failed:${name}`]);
  });
  it("сбой отличим от явного false: enforced=false без сбоя — Г/gateway_only без причин", () => {
    expect(computeEnvironment(with_({ enforcedConfirmed: false }))).toMatchObject({ env_mode: "G", isolation: "gateway_only", reasons: [] });
  });
  it("два сбоя — обе причины, порядок не важен", () => {
    expect(computeEnvironment(with_({ failed: ["files", "creds"] })).reasons).toEqual(["probe_failed:creds", "probe_failed:files"]);
    expect(computeEnvironment(with_({ failed: ["creds", "files"] })).reasons).toEqual(["probe_failed:creds", "probe_failed:files"]);
  });
  it("список сбоев не из известных имён или не массив → факты неполны, П", () => {
    expect(computeEnvironment(with_({ failed: ["x"] as never })).reasons).toEqual(["facts_invalid"]);
    expect(computeEnvironment({ ...GOOD, failed: undefined } as never).reasons).toEqual(["facts_invalid"]);
  });
});

describe("D109 граница входа: список hosts и записи пробы", () => {
  it("пустой идентификатор среди hosts → П", () => {
    const r = computeEnvironment(with_({ topology: { ...GOOD.topology, imperiumHosts: ["h-i", ""] } }));
    expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only" });
    expect(r.reasons).toEqual(["facts_invalid"]);
  });
  it("разреженный список hosts → П", () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = ["h-i", , "h-j"] as unknown as string[];
    expect(computeEnvironment(with_({ topology: { ...GOOD.topology, imperiumHosts: sparse } })).reasons).toEqual(["facts_invalid"]);
  });
  it("разреженный список записей файловой пробы → П", () => {
    // eslint-disable-next-line no-sparse-arrays
    const es = [...entries("EACCES", "EPERM", "EACCES", "EACCES"), ,] as never;
    expect(computeEnvironment(with_({ files: { method: "process", entries: es } })).reasons).toEqual(["facts_invalid"]);
  });
});

describe("D109: уровень — только из свежих фактов; сохранённая запись не повышает и не сохраняет гарантию", () => {
  const fresh = (current: unknown, record: unknown = null) => effectiveEnvironment({ declared: "G", record: record as never, current: current as never });
  const stored = { ...computeEnvironment(GOOD), hostId: "h-a", facts: GOOD, factsKey: factsKey(GOOD) as string };
  const LOW = { env_mode: "P", isolation: "gateway_only" };
  it("нет записи, свежие факты Г → Г (по свежим фактам), changed=false", () => {
    expect(fresh(GOOD)).toEqual({ env_mode: "G", isolation: "gateway_only", source: "fresh", changed: false });
  });
  it("декларация Г без свежих фактов → П", () => {
    expect(fresh(null)).toEqual({ ...LOW, source: "default", changed: false });
    expect(fresh(undefined, stored)).toEqual({ ...LOW, source: "default", changed: true });
  });
  it.each([[undefined], [null], [{}], [""]])("запись Г, свежих фактов нет (%j) → П", (cur) => {
    expect(fresh(cur, stored)).toMatchObject({ ...LOW, source: "default" });
  });
  it("запись Г, свежие факты показывают успех записи в код → П, changed=true", () => {
    const cur = with_({ files: { method: "process", entries: entries("EACCES", "ok", "EACCES", "EACCES") } });
    expect(fresh(cur, stored)).toEqual({ ...LOW, source: "fresh", changed: true });
  });
  it("запись П, свежие факты Г → Г по свежим фактам (запись ни при чём)", () => {
    const pf = with_({ files: { method: "unavailable" } });
    const p = { ...computeEnvironment(pf), hostId: "h-a", facts: pf, factsKey: factsKey(pf) as string };
    expect(fresh(GOOD, p)).toEqual({ env_mode: "G", isolation: "gateway_only", source: "fresh", changed: true });
  });
  it("запись Г/enforced, свежий сбой enforced → П/gateway_only", () => {
    const ef = with_({ enforcedConfirmed: true });
    const rec = { ...computeEnvironment(ef), hostId: "h-a", facts: ef, factsKey: factsKey(ef) as string };
    expect(fresh(with_({ failed: ["enforced"] }), rec)).toEqual({ ...LOW, source: "fresh", changed: true });
  });
  it.each([
    ["нет facts", { facts: undefined }], ["facts null", { facts: null }], ["facts {}", { facts: {} }], ["нет ключа", { factsKey: undefined }], ["пустой ключ", { factsKey: "" }],
  ])("повреждённая запись (%s) не меняет уровень, вычисленный из свежих фактов", (_n, patch) => {
    expect(fresh(GOOD, { ...stored, ...patch })).toMatchObject({ env_mode: "G", isolation: "gateway_only", source: "fresh" });
    expect(fresh(with_({ files: { method: "unavailable" } }), { ...stored, ...patch })).toMatchObject({ ...LOW, source: "fresh" });
  });
  it("порядок записей пробы не влияет на changed", () => {
    const shuffled = with_({ files: { method: "process", entries: [...entries("EACCES", "EPERM", "EACCES", "EACCES")].reverse() } });
    expect(fresh(shuffled, stored)).toMatchObject({ env_mode: "G", changed: false });
  });
  it("смена пути каталога при тех же исходах: уровень из свежих фактов, changed=true", () => {
    const withPath = (path: string) => with_({ files: { method: "process", entries: entries("EACCES", "EPERM", "EACCES", "EACCES").map((e) => (e.target === "data_dir" ? { ...e, path } : e)) } });
    const rec = { ...computeEnvironment(withPath("/data/a")), hostId: "h-a", facts: withPath("/data/a"), factsKey: factsKey(withPath("/data/a")) as string };
    expect(fresh(withPath("/data/b"), rec)).toMatchObject({ source: "fresh", changed: true });
    expect(factsKey(withPath("/data/a"))).not.toBe(factsKey(withPath("/data/b")));
  });
  it("свежие факты неполны (нет любого из шести полей) → П", () => {
    for (const key of ["files", "credentials", "topology", "platform", "enforcedConfirmed", "failed"]) expect(fresh(without(key), stored)).toMatchObject({ ...LOW, source: "default" });
  });
});

describe("T575-03: «нет данных» никогда не «подтверждено»", () => {
  it("computeEnvironment на неполных фактах → низший режим без исключения", () => {
    const r = computeEnvironment({ ...GOOD, topology: { ...GOOD.topology, imperiumHosts: undefined } } as never);
    expect(r).toMatchObject({ env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable" });
    expect(r.reasons).toEqual(["facts_invalid"]);
    expect(computeEnvironment(undefined as never).env_mode).toBe("P");
  });
  it("неопределённый ID сервера (undefined, не null) → П", () => {
    const r = computeEnvironment({ ...GOOD, topology: { ...GOOD.topology, imperiumServerId: undefined } } as never);
    expect(r.env_mode).toBe("P");
    expect(r.reasons).toEqual(["facts_invalid"]);
  });
  it("credentials: state=done без явной пары denied/denied → не Г; без state → не Г", () => {
    expect(computeEnvironment(with_({ credentials: { credentials: "denied", controllerApi: "denied" } as never })).env_mode).toBe("P");
  });
});
