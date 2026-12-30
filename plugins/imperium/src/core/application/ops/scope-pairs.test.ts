// D148 §3. Каждый снимок создаётся с миграциями заново, без переиспользования command_log.
import { expect, it, vi } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { CommandActor, CommandScope } from "../envelope.ts";
import type { PermissionLayers } from "../permissions/effective.ts";
import type { PermissionAction } from "../permissions/vocab.ts";

// Случаи D148 гоняют автоматизацию по любым сочетаниям области, в том числе вне видов любой политики, чтобы проверить разбор
// целей операциями. Сверка видов области (P3B-05c) стоит раньше права и проверяется отдельно (`subject.test.ts`); здесь она снята.
vi.mock("../automation-policies.ts", async () => ({
  ...(await vi.importActual<typeof import("../automation-policies.ts")>("../automation-policies.ts")), policyCoversScope: () => true,
}));

const T = [
  ["task.update", "task.update", { title: "Z" }],
  ["task.transition", "task.update", { to: "review" }],
  ["task.assign", "task.assign", { profile_revision_id: "r", assignee_node_id: "n" }],
  ["task.pause", "task.pause", {}], ["task.cancel", "task.cancel", {}],
  ["task.archive", "task.archive", {}], ["view.history", "history.view", {}],
  ["context.request", "context.request", { missing: ["Z"] }],
  ["result.report", "result.report", { result: "pass" }],
] as const;
const C = [["campaign.pause", "campaign.pause", {}], ["campaign.finish", "campaign.finish", {}]] as const;
const N = ["task.create", "task.create", { title: "Z", project_id: "p1", parent_id: "y" }] as const;
const L = [["view.filter", "task.view", {}], ["view.search", "task.view", { query: "x" }]] as const;
const resumes = [["task.resume", "task.resume", {}], ["campaign.resume", "task.resume", {}]] as const;
const channels = ["tool", "ui", "cli", "scheduler", "federation"] as const;
type Channel = (typeof channels)[number];
/** Кого выдаёт транспорт каждого канала (P3B-05d, T1401 (а)): агента — только `tool`, владельца с подписью — панель. */
const SUBJECT: Record<Channel, CommandActor> = {
  tool: agent("d"), ui: OWNER,
  cli: { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "th-d" } },
  scheduler: { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" },
  federation: { kind: "peer_node", id: "node-2", via: "federation", assurance: "A3" },
};
/** Ожидание по каналам — литералом из ответа архитектора: «прежнее» — ожидание случая, «отказ» — отказ права. */
type Channelled = "прежнее" | "отказ";
type Row = readonly [tool: Channelled, ui: Channelled, cli: Channelled, scheduler: Channelled, federation: Channelled];
const BY_CHANNEL: Record<string, Row> = {
  "task.view": ["прежнее", "прежнее", "прежнее", "прежнее", "отказ"],
  "history.view": ["прежнее", "прежнее", "прежнее", "прежнее", "отказ"],
  "task.pause": ["прежнее", "прежнее", "прежнее", "прежнее", "отказ"],
  "context.request": ["прежнее", "прежнее", "прежнее", "отказ", "отказ"],
  "campaign.pause": ["прежнее", "прежнее", "прежнее", "отказ", "отказ"],
  "task.assign": ["прежнее", "прежнее", "отказ", "прежнее", "отказ"],
  "task.resume": ["прежнее", "прежнее", "отказ", "прежнее", "отказ"],
  "task.create": ["прежнее", "прежнее", "отказ", "отказ", "отказ"],
  "task.update": ["прежнее", "прежнее", "отказ", "отказ", "отказ"],
  // P3B-13: свои действия отмены и архивации с теми же субъектами, что у правки.
  "task.cancel": ["прежнее", "прежнее", "отказ", "отказ", "отказ"],
  "task.archive": ["прежнее", "прежнее", "отказ", "отказ", "отказ"],
  "campaign.finish": ["прежнее", "прежнее", "отказ", "отказ", "отказ"],
  "result.report": ["прежнее", "отказ", "отказ", "отказ", "отказ"],
};
const denied = (action: string, via: Channel): boolean => BY_CHANNEL[action]![channels.indexOf(via)] === "отказ";
/** Обращения проверки доказательства владельца на панели: снято один раз и закреплено, лишнее обращение краснит. */
const PROOF = [
  ["get", "command_log"], ["get", "owner_credential"], ["get", "approval_lockout"], ["get", "approval"],
  ["run", "approval"], ["run", "approval_lockout"],
] as const;
/** Чтение основания (T1401 (б)): только канал `tool`, ровно одно `all` первым в первой транзакции. */
const BASIS = /FROM execution_attempt a\b[\s\S]*a\.thread_node_id = \? AND a\.thread_id = \?/;
const S = '{"status":"rejected","entity_refs":[],"event_id":null,"error":{"code":"scope_mismatch","i18n_key":"error.scope_mismatch","params":{},"retryable":false}}';
type Role = PermissionLayers["role"];
type Op = readonly [string, PermissionAction, unknown];
type Setup = (k: Kit) => void;
type Want = "revision" | "zero" | "one" | "guard" | "disabled" | "empty" | "visible";
/** `before` — ожидание до перевода, когда случай выбирает своё по каналу сам. */
type Input = { op: Op; scope: CommandScope; role: Role; want: Want; via: Channel; expected_rev?: number; before?: Want };
const allow = (action: PermissionAction, scope: CommandScope): Role => ({ allow: [{ action, scope }] });
const none: Setup = () => {};

function watch(k: Kit) {
  const calls: unknown[][] = [];
  const port = k.st.port;
  for (const method of ["transaction", "get", "all", "run"] as const) {
    const original = port[method];
    Object.assign(port, { [method]: (...args: unknown[]) => {
      calls.push([method, ...args]);
      return Reflect.apply(original, port, args);
    } });
  }
  return calls;
}

function checkScope(bytes: string, calls: unknown[][], want: Want, via: Channel) {
  expect(bytes).toBe(S);
  expect(calls.map(c => c[0])).toEqual(want === "zero"
    ? [...head(via), "transaction", "run"]
    : [...head(via), "get", "transaction", "run"]);
  expect(calls[via === "tool" ? 2 : 1]![1]).toMatch(/FROM command_log/i);
  expect(calls.at(-1)![1]).toMatch(/INSERT INTO command_log/i);
  if (want === "one") expect(calls[head(via).length]![1]).not.toMatch(/\b(rev|phase|state|title|availability)\b/i);
}

function expectedPath({ want, via, op, expected_rev }: Input): Want {
  // Отказ права даётся раньше проверки ревизии; незарегистрированная операция — раньше права.
  if (want !== "disabled" && denied(op[1], via)) return "guard";
  return expected_rev !== undefined && op[0] === "view.history" && want === "one" ? "revision" : want;
}

/** Начало перечня обращений до чтения цели: установление субъекта, поиск повтора и проверка доказательства. */
function head(via: Channel): string[] {
  const basis = via === "tool" ? ["all"] : [];
  const proof = via === "ui" ? PROOF.map(p => p[0]) : [];
  return ["transaction", ...basis, "get", ...proof];
}

/** Чтение основания и проверка доказательства; у незарегистрированной операции доказательство не проверяется. */
function checkSubjectReads(want: Want, via: Channel, calls: unknown[][]) {
  expect(calls.filter(c => BASIS.test(String(c[1])))).toHaveLength(via === "tool" ? 1 : 0);
  if (via !== "ui" || want === "disabled") return;
  const tables = calls.slice(2, 2 + PROOF.length).map(c => [c[0], /(?:FROM|INTO|UPDATE) (\w+)/.exec(String(c[1]))?.[1]]);
  expect(tables).toEqual(PROOF);
}

function checkResult(want: Want, r: ReturnType<Kit["execute"]>, bytes: string, calls: unknown[][], via: Channel) {
  /** Место чтения `command_log`: на канале `tool` перед ним стоит чтение основания. */
  const log = head(via).indexOf("get");
  checkSubjectReads(want, via, calls);
  if (want === "revision") {
    expect(bytes).toBe('{"status":"rejected","entity_refs":[],"event_id":null,"error":{"code":"rev_unchecked","i18n_key":"error.rev_unchecked","params":{},"retryable":false}}');
    expect(calls.map(c => c[0])).toEqual(head(via));
    expect(calls[log]![1]).toMatch(/FROM command_log/i);
  } else if (want === "guard") {
    expect(r.error).toMatchObject({ code: "permission_denied", retryable: false });
    expect(calls.map(c => c[0])).toEqual([...head(via), "transaction", "run"]);
  } else if (want === "disabled") expect(r.error).toMatchObject({ code: "unknown_operation", retryable: true });
  else if (want === "empty" || want === "visible") {
    expect(r.status).toBe("ok");
    expect(r.entity_refs).toEqual(want === "empty" ? [] : [{ type: "task", id: "x", rev: 1 }]);
    expect(calls.filter(c => c[0] === "all")).toHaveLength(via === "tool" ? 2 : 1);
  } else checkScope(bytes, calls, want, via);
}

function sample(input: Input, setup: Setup, command_id: string) {
  const { op: [name, , payload], scope, via, role, expected_rev } = input;
  const k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: { ...OPEN_LAYERS, role } }) });
  try {
    setup(k);
    // Служебная задача с идущей попыткой исполнителя — одна на всех каналах; свидетельство берётся до наблюдения за портом.
    k.seat(agent("d"));
    const evidence = k.evidence(SUBJECT[via], { command_id, name, scope, payload, ...(expected_rev === undefined ? {} : { expected_rev }) });
    const calls = watch(k);
    const r = k.execute(name, { evidence, command_id, scope, payload, expected_rev });
    const trace = JSON.stringify(calls);
    const bytes = JSON.stringify(r);
    const want = expectedPath(input);
    checkResult(want, r, bytes, calls, via);
    const log = k.rows("SELECT * FROM command_log");
    const events = k.rows("SELECT * FROM event");
    expect(log).toHaveLength(want === "disabled" || want === "revision" ? 0 : 1);
    expect(events).toHaveLength(want === "empty" || want === "visible" ? 1 : 0);
    expect(k.rows("SELECT id FROM outbox")).toEqual([]);
    return { bytes, trace, records: JSON.stringify([log, events]) };
  } finally { k.close(); }
}

/** Пары, прошедшие проверку: по каналу и пути; и те из них, где ожидание прежнего распределения стало отказом права. */
const counted = new Map<Channel, Partial<Record<Want, number>>>(channels.map(via => [via, {}]));
const turned: Record<Channel, number> = { tool: 0, ui: 0, cli: 0, scheduler: 0, federation: 0 };

function count(input: Input) {
  const path = expectedPath(input);
  const paths = counted.get(input.via)!;
  paths[path] = (paths[path] ?? 0) + 1;
  // Прежнее распределение — то, что у `tool`; у `cli` отказы были и до перевода.
  const before = expectedPath({ ...input, via: "tool", want: input.before ?? input.want });
  if (input.via !== "cli" && path === "guard" && before !== "guard") turned[input.via]++;
}

let command = 0;
function pair(input: Input, right: Setup, left = none) {
  const id = "01930000-0000-7000-9000-" + String(++command).padStart(12, "0");
  const missing = sample(input, left, id);
  expect(sample(input, right, id)).toEqual(missing);
  count(input);
  return missing.bytes;
}

function variants(op: Op, scope: CommandScope, role: Role, want: Want, right: Setup, left = none) {
  for (const via of channels) for (const expected_rev of [undefined, 9]) {
    pair({ op, scope, role, want, via, expected_rev }, right, left);
  }
}

function task(state: string, linked = true): Setup {
  return k => {
    k.seedCampaign("c1", { project_id: state === "common" ? null : "p1" });
    k.seedCampaign("c2");
    const campaign_id = state === "foreign" ? "c2" : "c1";
    if (state !== "dangling") k.seedTask("y", {
      project_id: ["p2", "common"].includes(state) ? "p2" : "p1",
      campaign_id: state === "other" ? "c2" : campaign_id,
    });
    k.seedTask("x", { campaign_id, phase: ["accepted", "archived"].includes(state) ? state : "work" });
    if (linked && state !== "normal") k.st.port.run("UPDATE task SET parent_id='y' WHERE id='x'");
    if (state === "deleted") k.st.port.run("DELETE FROM task WHERE id='x'");
  };
}

function campaign(state: string): Setup {
  return k => {
    k.seedCampaign("c1", { project_id: state === "foreign" ? "p3" : "p2", state: state === "accepted" ? "completed" : "active" });
    if (state === "deleted") k.st.port.run("DELETE FROM campaign WHERE id='c1'");
    if (state === "p2") k.seedTask("y", { project_id: "p2" });
  };
}

const node = { node: "n" };
const x = { task: "x" };
const project = { project: "p1" };
const c = { campaign: "c1" };
const otherNode = (op: Op): Op => op[0] === "task.assign"
  ? ["task.assign", "task.assign", { profile_revision_id: "r", assignee_node_id: "other" }] : op;
const states = ["normal", "foreign", "accepted", "deleted", "p2"];
for (const op of [...T, ...C, N, ...L, ...resumes]) for (const via of channels) {
  it("fullnode " + op[0] + " " + via, () => {
    const byCampaign = op[0].startsWith("campaign.") || op[0] === "task.create";
    for (const second of [false, true]) for (const state of states) {
      const scope = byCampaign ? { ...c, ...project, ...node } : { ...x, ...node, ...(second ? c : {}) };
      pair({ op: otherNode(op), via, role: allow(op[1], node), scope,
        expected_rev: byCampaign && second ? 1 : undefined, want: op[0].endsWith(".resume") ? "disabled" : "zero" },
      byCampaign ? campaign(state) : task(state, state === "p2"));
    }
  });
}

const hidden = [
  ["I01", "hidden"], ["I02", "foreign"], ["I03", "accepted"], ["I03", "archived"],
  ["I04", "deleted"], ["I05", "p2"], ["I05", "common"], ["I06", "dangling"], ["I06", "other"],
];
const grants = [
  "t", "c", "p", "n", "tc", "tp", "tn", "cp", "cn", "pn", "tcp", "tcn", "tpn", "cpn", "tcpn",
];
function combinations(action: PermissionAction) {
  const deny = [{ action, scope: { task: "y" } }];
  return grants.map(keys => {
    const grant = Object.assign({}, ...[...keys].map(key => ({ t: x, c, p: project, n: node })[key]));
    return { scope: { ...x, ...grant }, role: { allow: [{ action, scope: grant }], deny } };
  });
}
for (const [id, state] of hidden) for (const op of T) {
  it(id + " " + state + " " + op[0], () => {
    const right = task(state!);
    for (const { scope, role } of combinations(op[1])) {
      variants(scope.node ? otherNode(op) : op, scope, role, scope.node ? "zero" : "one", right);
    }
    variants(op, x, allow(op[1], x), "one", right);
    variants(op, x, { allow: "all", deny: [{ action: op[1], scope: { task: "y" } }] }, "one", right);
  }, 60000);
}

for (const op of T) {
  it("I07 " + op[0], () => {
    for (const area of [{}, c, { campaign: "c2" }]) for (const state of states) {
      variants(otherNode(op), { ...x, ...node, ...area }, allow(op[1], node), "zero", task(state, state === "p2"));
    }
  }, 30000);
  it("I08 " + op[0], () => {
    for (const via of channels) for (const expected_rev of [undefined, 9]) {
      const guess = (campaign: string) => pair({
        op, scope: { ...x, campaign }, role: allow(op[1], x), via, expected_rev, want: "one",
      }, task("hidden"));
      expect(guess("c1")).toBe(guess("c2"));
    }
  });
  it("I14 " + op[0], () => {
    const roles: Role[] = [allow(op[1], { task: "y" }), { allow: [] }, { allow: "all", deny: [{ action: op[1], scope: x }] }];
    for (const role of roles) variants(op, x, role, "guard", task("normal"));
  });
}

const noParent: Op = ["task.create", "task.create", { title: "Z", project_id: "p1" }];
for (const op of [...C, N, noParent]) it("I09 " + op[0] + JSON.stringify(op[2]), () => {
  for (const state of ["normal", "accepted", "deleted"]) {
    variants(op, { ...c, ...project }, allow(op[1], project), "one", campaign(state));
  }
});

it("I10 общая кампания", () => {
  const common: Setup = k => k.seedCampaign("c1", { project_id: null });
  for (const link of ["project", "campaign"]) {
    variants(N, { ...c, ...project }, allow("task.create", project), "one", k => {
      common(k);
      k.seedCampaign("c2");
      k.seedTask("y", link === "project" ? { project_id: "p2" } : { campaign_id: "c2" });
    }, common);
  }
});

it("I11 неприменимая задача", () => {
  for (const state of ["normal", "accepted", "deleted"]) variants(N, { ...c, ...x }, allow("task.create", x), "zero", campaign(state));
});

for (const op of [...C, N, ...L]) it("I12 " + op[0], () => {
  const list = op[0].startsWith("view.");
  for (const state of ["normal", "accepted", "foreign"]) {
    const setup: Setup = k => {
      k.seedCampaign("c1", { project_id: state === "foreign" ? "p2" : "p1", state: state === "accepted" ? "completed" : "active" });
      k.seedTask("y");
    };
    variants(op, { ...(list ? x : c), ...node }, allow(op[1], node), "zero", list ? task(state) : setup);
  }
});

const broken = [
  "UPDATE task SET current_assignment_id='as-y' WHERE id='x'",
  "UPDATE task SET current_assignment_id='missing' WHERE id='x'",
  "UPDATE task SET current_attempt_id='b' WHERE id='x'",
  "UPDATE task SET current_attempt_id='missing' WHERE id='x'",
  "UPDATE execution_attempt SET assignment_id='as-y' WHERE id='a'",
  "UPDATE task SET current_assignment_id='next' WHERE id='x'",
];
for (const sql of broken) it("I13 " + sql, () => {
  variants(["task.cancel", "task.cancel", {}], x, allow("task.cancel", x), "one", k => {
    task("normal")(k);
    k.seedAttempt("x", "a", "finished");
    k.seedAttempt("y", "b", "running");
    k.st.port.run("UPDATE assignment SET state='withdrawn' WHERE id='as-x'");
    k.seedAttempt("x", "next-attempt", "finished", { assignment: "next", no: 2 });
    k.st.port.run("UPDATE task SET current_attempt_id='a', current_assignment_id='as-x' WHERE id='x'");
    k.st.port.run(sql);
  });
});

const visible: Setup = k => { k.seedCampaign("c1"); k.seedTask("x"); };
const withHidden: Setup = k => {
  visible(k);
  k.seedTask("a", { title: "x", priority: 10 });
  k.seedTask("y", { project_id: "p2" });
  k.st.port.run("UPDATE task SET parent_id='y' WHERE id='a'");
};

function observedList(reads: { rows: number; title: number; rev: number }): Setup {
  return k => {
    k.seedCampaign("c1");
    k.seedTask("y");
    k.seedTask("x", { phase: "work", title: "Заявка" });
    k.st.port.run("UPDATE task SET parent_id='y' WHERE id='x'");
    const port = k.st.port;
    const all = port.all.bind(port);
    Object.assign(port, { all: (...args: Parameters<typeof all>) => {
      const rows = all(...args);
      for (const row of rows) {
        if (row.id !== "x") continue;
        reads.rows++;
        for (const key of ["title", "rev"] as const) {
          const value = row[key];
          Object.defineProperty(row, key, { get() { reads[key]++; return value; } });
        }
      }
      return rows;
    } });
  };
}

for (const [name, action] of L) for (const via of channels) {
  it("I15 T786 " + name + " " + via, () => {
    const op: Op = [name, action, name === "view.search" ? { query: "Заявка" } : {}];
    const role: Role = { allow: "all", deny: [{ action, scope: { task: "y" } }] };
    const reads = { rows: 0, title: 0, rev: 0 };
    const refused = denied(action, via);
    pair({ op, scope: x, via, role, want: "empty" }, observedList(reads));
    expect(reads).toEqual({ rows: refused ? 0 : 1, title: 0, rev: 0 });

    const allowed = { rows: 0, title: 0, rev: 0 };
    sample({ op, scope: x, via, role: { allow: "all" }, want: "visible" },
      observedList(allowed), "01930000-0000-7000-9000-000000000786");
    expect(allowed.rows).toBe(refused ? 0 : 1);
    if (refused) expect(allowed.rev).toBe(0);
    else expect(allowed.rev).toBeGreaterThan(0);
    if (name === "view.search" && !refused) expect(allowed.title).toBeGreaterThan(0);
  });
}

function listPairs(op: Op, via: Channel, expected_rev?: number) {
  const closed: Role = { allow: "all", deny: [{ action: "task.view", scope: x }] };
  const roles: Role[] = [allow("task.view", x), { allow: "all", deny: [{ action: "task.view", scope: { task: "y" } }] }];
  const want = expected_rev === undefined ? "empty" : "revision";
  for (const [, state] of hidden) {
    for (const role of roles) pair({ op, scope: x, via, role, want, expected_rev }, task(state));
    pair({ op, scope: x, via, role: closed, want: "guard", expected_rev }, task(state));
  }
  if (expected_rev !== undefined) pair({ op, scope: x, via, role: { allow: "all" }, want, expected_rev }, none);
}

for (const op of L) for (const via of channels) {
  it("I15 " + op[0] + " " + via, () => {
    for (const rev of [undefined, 9, 1]) listPairs(op, via, rev);
  }, 30000);
  it("I15 G06 видимая строка " + op[0] + " " + via, () => {
    const page: Op = [op[0], op[1], { ...op[2], limit: 1 }];
    for (const expected_rev of [undefined, 9, 1]) {
      const input = { op: page, scope: project, via, expected_rev };
      pair({ ...input, role: allow("task.view", project), want: expected_rev === undefined ? "visible" : "revision" }, withHidden, visible);
      pair({ ...input, role: { allow: "all", deny: [{ action: "task.view", scope: project }] }, want: "guard" }, withHidden, visible);
    }
  });
}

for (const via of channels) it("G01 отсутствие и видимость при ревизии " + via, () => {
  for (const expected_rev of [9, 1]) {
    pair({ op: ["view.history", "history.view", {}], scope: x, via, expected_rev, role: { allow: "all" }, want: "revision" }, visible);
  }
});

// P7-06b: переход в accepted больше не отключённая ветвь — это обычный отказ правила перехода, его пары ушли отсюда.
for (const op of resumes) {
  it("I16 " + op[0], () => {
    for (const state of ["normal", "accepted"]) {
      const isCampaign = op[0] === "campaign.resume";
      variants(op, isCampaign ? c : x, { allow: [] }, "disabled", isCampaign ? campaign(state) : task(state));
    }
  });
}

/** Последним: числа из таблиц архитектора (D743) литералом — потерянная часть перебора краснит набор. */
it("перечень пар полон: 17 700 по каналам и путям, отказом права стали 5 942", () => {
  expect(Object.fromEntries(counted)).toStrictEqual({
    tool: { zero: 1742, one: 1451, revision: 165, guard: 114, empty: 38, disabled: 28, visible: 2 },
    ui: { zero: 1558, one: 1285, revision: 165, guard: 464, empty: 38, disabled: 28, visible: 2 },
    cli: { zero: 600, one: 421, revision: 165, guard: 2286, empty: 38, disabled: 28, visible: 2 },
    scheduler: { zero: 584, one: 415, revision: 165, guard: 2308, empty: 38, disabled: 28, visible: 2 },
    federation: { guard: 3512, disabled: 28 },
  });
  expect([...counted.values()].flatMap(paths => Object.values(paths)).reduce((a, b) => a + b, 0)).toBe(17700);
  expect(turned).toStrictEqual({ tool: 0, ui: 350, cli: 0, scheduler: 2194, federation: 3398 });
  expect(Object.values(turned).reduce((a, b) => a + b, 0)).toBe(5942);
});
