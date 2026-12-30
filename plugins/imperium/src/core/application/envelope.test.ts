// P3B-01: конверт команды C-CMD-1 версия 1 — разбор и отказные пути (invalid_envelope).
import { describe, expect, it } from "vitest";
import { parseEnvelope as parse } from "./envelope.ts";
import type { Application } from "./execute.ts";

const ACTOR = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const parseEnvelope = (raw: unknown, ...rest: [unknown?]) => parse(raw, rest.length === 0 ? ACTOR : rest[0]);

const good = () => ({
  command_id: "01930000-0000-7000-8000-000000000001",
  name: "task.create",
  scope: { project: "p1" },
  payload: { title: "t" },
  issued_at: 1000,
  correlation_id: "corr-1",
});

describe("parseEnvelope", () => {
  it("принимает минимальный конверт и переносит поля как есть", () => {
    const r = parseEnvelope(good());
    expect(r).toEqual({ ok: true, value: { ...good(), actor: ACTOR } });
  });

  it("принимает все необязательные поля", () => {
    const actor = {
      kind: "agent", id: "a1", via: "tool", assurance: "A1attested", env_mode: "P", attempt_id: "at1",
      thread_ref: { nodeId: "n1", localId: "thr_1" },
    };
    const full = {
      ...good(),
      scope: { campaign: "c1", project: "p1", task: "t1", node: "n1" },
      expected_rev: 0,
      causation_id: "cause-1",
    };
    expect(parseEnvelope(full, actor)).toEqual({ ok: true, value: { ...full, actor } });
  });

  it("отбрасывает неизвестные поля верхнего уровня (новое поле — minor)", () => {
    const r = parseEnvelope({ ...good(), future_field: 1 });
    expect(r).toEqual({ ok: true, value: { ...good(), actor: ACTOR } });
  });

  it("actor и assurance из тела не принимаются: берётся разрешённый субъект (F-01)", () => {
    const r = parseEnvelope({ ...good(), actor: { kind: "agent", id: "evil", via: "tool", assurance: "A3" } }, { ...ACTOR, assurance: "A0" });
    expect(r).toEqual({ ok: true, value: { ...good(), actor: { ...ACTOR, assurance: "A0" } } });
  });

  it("неверный разрешённый субъект → invalid_envelope по пути поля", () => {
    expect(parseEnvelope(good(), undefined)).toEqual({ ok: false, detail: "actor" });
    expect(parseEnvelope(good(), { ...ACTOR, assurance: "A9" })).toEqual({ ok: false, detail: "actor.assurance" });
  });

  it.each([
    ["не объект", null],
    ["строка", "x"],
    ["массив", []],
    ["нет command_id", { ...good(), command_id: undefined }],
    ["command_id пустой", { ...good(), command_id: "  " }],
    ["command_id не UUIDv7", { ...good(), command_id: "01930000-0000-4000-8000-000000000001" }],
    ["нет name", { ...good(), name: undefined }],
    ["expected_rev отрицательный", { ...good(), expected_rev: -1 }],
    ["expected_rev дробный", { ...good(), expected_rev: 1.5 }],
    ["expected_rev строка", { ...good(), expected_rev: "3" }],
    ["нет payload", { ...good(), payload: undefined }],
    ["issued_at дробный", { ...good(), issued_at: 1.5 }],
    ["issued_at отрицательный", { ...good(), issued_at: -1 }],
    ["нет correlation_id", { ...good(), correlation_id: undefined }],
    ["causation_id пустой", { ...good(), causation_id: "" }],
    ["scope не объект", { ...good(), scope: "p1" }],
    ["scope.project пустой", { ...good(), scope: { project: "" } }],
  ])("отвергает: %s", (_title, raw) => {
    const r = parseEnvelope(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.detail.length).toBeGreaterThan(0);
  });

  it.each([
    ["actor.kind вне словаря", { ...ACTOR, kind: "root" }],
    ["actor.id пустой", { ...ACTOR, id: "" }],
    ["actor.via вне словаря", { ...ACTOR, via: "telepathy" }],
    ["actor.assurance вне словаря", { ...ACTOR, assurance: "A9" }],
    ["env_mode вне P|G", { ...ACTOR, env_mode: "X" }],
    ["attempt_id пустой", { ...ACTOR, attempt_id: "" }],
    ["thread_ref без localId", { ...ACTOR, thread_ref: { nodeId: "n" } }],
  ])("отвергает субъект транспорта: %s", (_title, actor) => {
    const r = parseEnvelope(good(), actor);
    expect(r.ok).toBe(false);
  });

  it("указывает путь первого неверного поля", () => {
    const r = parseEnvelope({ ...good(), command_id: undefined });
    expect(r).toEqual({ ok: false, detail: "command_id" });
  });
});

describe("P3B-05d, (1): субъект в execute — только свидетельство канала", () => {
  it("литерал субъекта не проходит по типу", () => {
    const app = null as unknown as Application;
    // @ts-expect-error — прежний субъект свидетельством не является
    void (() => app.execute(good(), { kind: "user", id: "u1", via: "ui", assurance: "A2" }));
  });
});

describe("признак постоянного идентификатора субъекта (P3B-05b)", () => {
  it.each([true, false])("id_permanent=%s переносится в конверт", (id_permanent) => {
    expect(parseEnvelope(good(), { ...ACTOR, id_permanent })).toEqual({ ok: true, value: { ...good(), actor: { ...ACTOR, id_permanent } } });
  });

  it.each(["true", 1, null])("id_permanent=%o — invalid_envelope", (id_permanent) => {
    expect(parseEnvelope(good(), { ...ACTOR, id_permanent })).toEqual({ ok: false, detail: "actor.id_permanent" });
  });
});
