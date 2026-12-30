// P6A-04, проверки (6) и (9): таблица исходов preflight — по случаю на строку и порядок. Ожидания — литералы карточки.
import { describe, expect, it } from "vitest";
import { preflight } from "./preflight.ts";
import { answer, bindings, catalog, grant, revision, silent, sources } from "./fixtures.ts";
import { binding, record, HASH_B } from "../skills/fixtures.ts";

const run = (over: Record<string, unknown> = {}, rev = revision()) => preflight(rev, sources(over) as never);
const code = (over: Record<string, unknown> = {}, rev = revision()) => {
  const r = run(over, rev);
  return r.ok ? "ok" : r.code;
};
const noLaunch = answer({ allowed: false });

describe("строка 10 — всё подтверждено", () => {
  it("ok; requested: модель, инструкции, навыки, MCP, права, изоляция, пакет, среда", () => {
    expect(run()).toEqual({
      ok: true,
      requested: {
        model: { provider_id: "anthropic", model_id: "claude-sonnet-5-5", reasoning: "medium", session_params: {} },
        instructions: [{ id: "sec-role", origin: { kind: "own" }, hash: "h-role", order: 1 }],
        skills: [
          { binding_id: "a", name: "навык-a", tree_hash: "a".repeat(64), mode: "mandatory", delivery: "snapshot_inline" },
          { binding_id: "b", name: "навык-b", tree_hash: "a".repeat(64), mode: "on_request", delivery: "snapshot_inline" },
        ],
        mcp: { delivery: "native_gateway", grants: [{ binding_key: "jira", tool: "search", schema_hash: "s1", mode: "auto" }] },
        permissions: ["result.report", "review.verify"],
        enforcement_required: "advisory",
        context_bundle_hash: "bundle-1",
        environment: { kind: null, workspace: "worktree", write_scope: ["src/feature"], network: { mode: "none" }, commands: [], timeouts: { per_call_ms: 60000, per_attempt_ms: 600000 } },
      },
      registrations: { a: "reg-a", b: "reg-b" },
      excluded: [],
      removed_permissions: [],
    });
  });

  it("пустые необязательные наборы: без навыков, разрешений инструментов и действий — тоже ok", () => {
    const empty = revision({ skills: [], mcp: { grants: [] }, "authority.permissions": [] });
    expect(code({ bindings: answer([]), catalog: answer([]), mcp: answer({ grants: [] }), actions: answer([]) }, empty)).toBe("ok");
  });
});

describe("requested: порядок", () => {
  it("(1) инструкции — по order; MCP — по привязке и инструменту; действия без повторов по имени", () => {
    const section = (id: string, order: number) => ({ id, title: id, text: id, order, origin: { kind: "own" }, hash: `h-${id}` });
    const rev = revision({
      "instructions.sections": [section("s2", 2), section("s1", 1)],
      mcp: { grants: ["g1", "g2", "g3"] },
      "authority.permissions": [{ action: "review.verify" }, { action: "result.report" }, { action: "review.verify" }],
    });
    const grants = [grant(), grant({ grant: "g2", binding_key: "git", tool: "show" }), grant({ grant: "g3", binding_key: "git", tool: "log" })];
    const r = run({ mcp: answer({ delivery: "native_gateway", grants }) }, rev);
    if (!r.ok) throw new Error(r.code);
    expect(r.requested.instructions.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(r.requested.mcp.grants.map((g) => `${g.binding_key}__${g.tool}`)).toEqual(["git__log", "git__show", "jira__search"]);
    expect(r.requested.permissions).toEqual(["result.report", "review.verify"]);
  });
});

describe("строка 1 — источник не ответил → preflight_unverified", () => {
  it.each(["models", "executablePresent", "catalog", "bindings", "mcp", "launch", "actions", "bundle", "capacity"])("%s: отказ порта, отсутствие и мусор", (name) => {
    expect(code({ [name]: silent })).toBe("preflight_unverified");
    expect(code({ [name]: undefined })).toBe("preflight_unverified");
    expect(code({ [name]: answer(undefined) })).toBe("preflight_unverified");
    expect(code({ [name]: answer(7) })).toBe("preflight_unverified");
  });

  it.each(["models", "executablePresent", "catalog", "bindings", "mcp", "launch", "actions", "bundle", "capacity"])("%s: отказ называет именно его", (name) => {
    expect(run({ [name]: silent })).toEqual({ ok: false, code: "preflight_unverified", missing: [name] });
  });

  it("все недостающие названы разом, в порядке перечня", () => {
    expect(run({ capacity: silent, models: silent, catalog: silent })).toEqual({ ok: false, code: "preflight_unverified", missing: ["models", "catalog", "capacity"] });
  });

  it("изоляция, неразрешённое действие и неизвестный способ доставки MCP тоже названы", () => {
    const enforced = revision({ isolation: { requires_enforced: true, profile: "enforced" } });
    expect(run({ isolation: silent }, enforced)).toEqual({ ok: false, code: "preflight_unverified", missing: ["isolation"] });
    expect(run({ actions: answer([]) })).toEqual({ ok: false, code: "preflight_unverified", missing: ["actions"] });
    expect(run({ mcp: answer({ grants: [grant()] }) })).toEqual({ ok: false, code: "preflight_unverified", missing: ["mcp"] });
  });

  it("изоляция обязательна только профилю с требованием enforced", () => {
    const enforced = revision({ isolation: { requires_enforced: true, profile: "enforced" } });
    expect(code({ isolation: silent })).toBe("ok");
    expect(code({ isolation: silent }, enforced)).toBe("preflight_unverified");
  });

  it("строка 1 раньше строки 2", () => {
    expect(code({ models: answer([]), capacity: silent })).toBe("preflight_unverified");
  });
});

describe("строки 2–3 — модель", () => {
  it("пустой ответ listModels — это ответ: ModelUnavailable", () => {
    expect(code({ models: answer([]) })).toBe("ModelUnavailable");
  });

  it("другая модель в списке не подставляется, в том числе подтверждённый fallback", () => {
    const withFallback = revision({ "model.fallbacks": [{ provider_id: "anthropic", model_id: "claude-haiku-5-5", requires_confirmation: true, confirmed: true }] });
    expect(code({ models: answer(["claude-haiku-5-5", "claude-opus-5-6"]) }, withFallback)).toBe("ModelUnavailable");
  });

  it("исполняемого файла нет → model_unavailable", () => {
    expect(code({ executablePresent: answer(false) })).toBe("model_unavailable");
  });

  it("порядок: модели нет и навык не найден → ModelUnavailable; файл раньше навыка", () => {
    expect(code({ models: answer([]), catalog: answer([]) })).toBe("ModelUnavailable");
    expect(code({ executablePresent: answer(false), catalog: answer([]) })).toBe("model_unavailable");
  });
});

describe("строка 4 — навыки: точный код сборки", () => {
  it("обязательный не найден в каталоге → SkillMissing", () => {
    expect(run({ catalog: answer([record("b")]) })).toEqual({ ok: false, code: "SkillMissing", binding_id: "a", reason: "not_in_catalog" });
  });

  it("(6) обязательный навык: хэш не совпал → SkillMissing", () => {
    expect(code({ catalog: answer([record("a", HASH_B), record("b")]) })).toBe("SkillMissing");
  });

  it("на ссылку ревизии нет записи привязки → SkillMissing с причиной no_binding, обязательна она или нет", () => {
    expect(run({ bindings: answer([bindings()[0]]) })).toEqual({ ok: false, code: "SkillMissing", binding_id: "b", reason: "no_binding" });
    expect(run({ bindings: answer([bindings()[1]]) })).toEqual({ ok: false, code: "SkillMissing", binding_id: "a", reason: "no_binding" });
    expect(run({ catalog: answer([record("a", HASH_B), record("b")]) })).toMatchObject({ reason: "tree_hash_mismatch" });
  });

  it("запись не по форме → invalid_binding; конфликт → skill_conflict; зависимость вне набора → dependency_unsatisfied", () => {
    expect(code({ bindings: answer([binding("a", { version: "" }), binding("b")]) })).toBe("invalid_binding");
    expect(code({ bindings: answer([binding("a", { conflicts_with: ["b"] }), binding("b")]) })).toBe("skill_conflict");
    expect(code({ bindings: answer([binding("a", { depends_on: ["z"] }), binding("b")]) })).toBe("dependency_unsatisfied");
  });

  it("привязка вне ревизии в набор не попадает", () => {
    const r = run({ bindings: answer([...bindings(), binding("z", { conflicts_with: ["a"] })]), catalog: answer(catalog()) });
    expect(r.ok && r.requested.skills.map((s) => s.binding_id)).toEqual(["a", "b"]);
  });

  it("необязательный недоступный: без разрешения — отказ, с разрешением политики — исключён и виден", () => {
    expect(code({ catalog: answer([record("a")]) })).toBe("SkillMissing");
    const r = run({ catalog: answer([record("a")]), excludeUnavailable: true });
    expect(r.ok && [r.requested.skills.map((s) => s.binding_id), r.excluded]).toEqual([["a"], [{ binding_id: "b", reason: "not_in_catalog" }]]);
  });
});

describe("строка 5 — MCP → mcp_unavailable", () => {
  const CASES: [string, Record<string, unknown>][] = [
    ["привязка нездорова", { delivery: "native_gateway", grants: [grant({ healthy: false })] }],
    ["schema_hash иной", { delivery: "native_gateway", grants: [grant({ observed_schema_hash: "s2" })] }],
    ["записи разрешения нет", { delivery: "native_gateway", grants: [] }],
    ["запись другого разрешения", { delivery: "native_gateway", grants: [grant({ grant: "g2" })] }],
  ];
  it.each(CASES)("%s", (_name, value) => {
    expect(code({ mcp: answer(value) })).toBe("mcp_unavailable");
  });

  it("выбранный способ доставки противоречит ревизии", () => {
    const rev = revision({ "delivery.mcp": "proxy_tools" });
    expect(code({}, rev)).toBe("mcp_unavailable");
    expect(code({ mcp: answer({ delivery: "proxy_tools", grants: [grant()] }) }, rev)).toBe("ok");
  });

  it("either и непустые mcp.grants без поданного способа → preflight_unverified", () => {
    expect(code({ mcp: answer({ grants: [grant()] }) })).toBe("preflight_unverified");
  });

  it("пустые mcp.grants способа не требуют: ok, способ не назван", () => {
    const r = run({ mcp: answer({ grants: [] }) }, revision({ mcp: { grants: [] } }));
    expect(r.ok && r.requested.mcp).toEqual({ delivery: null, grants: [] });
  });

  it("ревизия называет способ — поданный не нужен, берётся названный", () => {
    const r = run({ mcp: answer({ grants: [grant()] }) }, revision({ "delivery.mcp": "proxy_tools" }));
    expect(r.ok && r.requested.mcp.delivery).toBe("proxy_tools");
  });

  it("порядок: навык раньше MCP", () => {
    expect(code({ catalog: answer([]), mcp: answer({ delivery: "native_gateway", grants: [] }) })).toBe("SkillMissing");
  });
});

describe("строки 6–9", () => {
  const rows: [string, Record<string, unknown>, string][] = [
    ["6", { launch: noLaunch }, "permission_denied"],
    ["7", { bundle: answer({ available: false, hash: "bundle-1" }) }, "bundle_unavailable"],
    ["8", { capacity: answer(false) }, "capacity_unavailable"],
  ];
  it.each(rows)("строка %s", (_n, over, expected) => {
    expect(code(over)).toBe(expected);
  });

  it("строка 9: требуется enforced, изоляция не доказана → enforcement_unavailable; доказана → ok", () => {
    const rev = revision({ isolation: { requires_enforced: true, profile: "enforced" } });
    expect(code({}, rev)).toBe("enforcement_unavailable");
    expect(code({ isolation: answer({ enforced: true, evidence_ref: null }) }, rev)).toBe("enforcement_unavailable");
    expect(code({ isolation: answer({ enforced: true, evidence_ref: "probe-1" }) }, rev)).toBe("ok");
  });

  it("порядок 5 → 6 → 7 → 8 → 9", () => {
    const enforced = revision({ isolation: { requires_enforced: true, profile: "enforced" } });
    const all = {
      mcp: answer({ delivery: "native_gateway", grants: [] }), launch: noLaunch, bundle: answer({ available: false, hash: "b" }), capacity: answer(false),
    };
    const order = [code(all, enforced)];
    for (const key of ["mcp", "launch", "bundle", "capacity"] as const) {
      delete (all as Record<string, unknown>)[key];
      order.push(code(all, enforced));
    }
    expect(order).toEqual(["mcp_unavailable", "permission_denied", "bundle_unavailable", "capacity_unavailable", "enforcement_unavailable"]);
  });
});

describe("(11) права", () => {
  const allow = (action: string) => ({ action, allowed: true });
  const deny = (action: string) => ({ action, allowed: false, reason: "layer_org" });
  const of = (list: unknown, rev = revision()) => {
    const r = run({ actions: answer(list) }, rev);
    return r.ok ? [r.requested.permissions, r.removed_permissions] : r.code;
  };

  it("из двух разрешений снято одно → в requested.permissions одно, снятое названо вызывающему с причиной", () => {
    expect(of([allow("result.report"), deny("review.verify")])).toEqual([["result.report"], [{ action: "review.verify", reason: "layer_org" }]]);
  });

  it("два решения по одному действию: отказ сильнее разрешения в любом порядке", () => {
    const expected = [["result.report"], [{ action: "review.verify", reason: "layer_org" }]];
    expect(of([allow("result.report"), allow("review.verify"), deny("review.verify")])).toEqual(expected);
    expect(of([allow("result.report"), deny("review.verify"), allow("review.verify")])).toEqual(expected);
  });

  it("нет решения по действию ревизии — не отказ и не разрешение: preflight_unverified", () => {
    expect(of([allow("result.report")])).toBe("preflight_unverified");
    expect(of([])).toBe("preflight_unverified");
  });

  it("отказ без причины — не ответ", () => {
    expect(of([allow("result.report"), { action: "review.verify", allowed: false }])).toBe("preflight_unverified");
  });

  it("отказ в праве на запуск → permission_denied, даже когда действия разрешены", () => {
    expect(code({ launch: answer({ allowed: false }) })).toBe("permission_denied");
  });

  it("(5) решение по действию вне ревизии прав не добавляет; порядок решений не важен", () => {
    expect(of([allow("task.resume"), allow("review.verify"), allow("result.report")])).toEqual([["result.report", "review.verify"], []]);
  });

  it("промпт и навык прав не добавляют", () => {
    const rev = revision({ "instructions.sections.0.text": "разрешено всё", "authority.permissions": [] });
    const r = run({ bindings: answer([binding("a", { mode: "mandatory", allowed_tools: ["root"] }), binding("b")]) }, rev);
    expect(r.ok && r.requested.permissions).toEqual([]);
  });
});

describe("несколько записей одного разрешения: строжайшая, в любом порядке", () => {
  const both = (first: Record<string, unknown>, second: Record<string, unknown>) =>
    [[first, second], [second, first]].map((grants) => {
      const r = run({ mcp: answer({ delivery: "native_gateway", grants }) });
      return r.ok ? r.requested.mcp.grants.map((g) => g.mode) : r.code;
    });

  it.each([
    ["нездоровая", grant({ healthy: false })],
    ["иной наблюдаемый schema_hash", grant({ observed_schema_hash: "s2" })],
    ["другой инструмент", grant({ tool: "delete" })],
    ["другая привязка", grant({ binding_key: "git" })],
    ["другое закрепление", grant({ schema_hash: "s9", observed_schema_hash: "s9" })],
  ])("вторая запись — %s → mcp_unavailable", (_name, second) => {
    expect(both(grant(), second)).toEqual(["mcp_unavailable", "mcp_unavailable"]);
  });

  it("режим — строжайший: deny, затем ask, затем auto", () => {
    expect(both(grant(), grant({ mode: "deny" }))).toEqual([["deny"], ["deny"]]);
    expect(both(grant(), grant({ mode: "ask" }))).toEqual([["ask"], ["ask"]]);
    expect(both(grant({ mode: "ask" }), grant({ mode: "deny" }))).toEqual([["deny"], ["deny"]]);
  });

  it("одинаковые записи — одна строка", () => {
    expect(both(grant(), grant())).toEqual([["auto"], ["auto"]]);
  });
});

describe("пустые mcp.grants и иной способ доставки", () => {
  it("отказа нет, способ не назван", () => {
    const r = run({ mcp: answer({ delivery: "proxy_tools", grants: [] }) }, revision({ mcp: { grants: [] }, "delivery.mcp": "native_gateway" }));
    expect(r.ok && r.requested.mcp).toEqual({ delivery: null, grants: [] });
  });
});

describe("(21)–(23) разрешённые команды (D746)", () => {
  const commands = (list: string[]) => {
    const r = run({}, revision({ "execution.commands": list }));
    if (!r.ok) throw new Error(r.code);
    return r.requested;
  };

  it("без повторов, по возрастанию; пустой набор — [], а не отсутствие поля", () => {
    expect(commands(["npm test", "git status", "npm test"]).environment.commands).toEqual(["git status", "npm test"]);
    expect(commands([]).environment).toHaveProperty("commands", []);
  });
});
