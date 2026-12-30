// P6A-10b (12) и D940 п. 3: перечень моделей хоста читается до команды; в каталог входит только однозначная запись
// доступного провайдера; молчащий провайдер — не «моделей нет».
import { describe, expect, it, vi } from "vitest";
import { ownerChannel } from "../../../tests/support/ops-kit.ts";
import type { Application } from "../../core/application/execute.ts";
import { createModelCatalog, type ModelCatalogContext } from "./model-catalog.ts";

interface Answer {
  providers?: { id: string; available: boolean }[];
  models?: { id: string; model: string }[];
  modelLoadError?: unknown;
}

/** Двойник `sdk.system.executionOptions`: без `providerId` — перечень провайдеров, с ним — его модели. */
function sdk(providers: { id: string; available: boolean }[], models: Record<string, Answer | (() => Promise<Answer>)>) {
  const asked: (string | undefined)[] = [];
  return {
    asked,
    system: {
      executionOptions: async (args: { providerId?: string } = {}) => {
        asked.push(args.providerId);
        if (args.providerId === undefined) return { providers, models: [], modelLoadError: null };
        const answer = models[args.providerId];
        const value = typeof answer === "function" ? await answer() : answer;
        return { providers, models: [], modelLoadError: null, ...value };
      },
    },
  };
}

const model = (id: string, wire = id) => ({ id, model: wire });
const choice = (providerId: string, modelId: string) => ({ providerId, modelId });

function started(double: ReturnType<typeof sdk>, execute: Application["execute"] = () => ({ status: "ok" }) as never) {
  const catalog = createModelCatalog({ timeoutMs: 50 });
  catalog.transports({ bb: { sdk: double as never }, application: { execute } } satisfies ModelCatalogContext);
  return catalog;
}

describe("каталог моделей", () => {
  it("только доступные провайдеры и записи, где id и model совпадают; недоступный не спрашивается", async () => {
    const double = sdk(
      [{ id: "claude-code", available: true }, { id: "codex", available: false }],
      { "claude-code": { models: [model("claude-sonnet-5-6"), model("sonnet", "claude-sonnet-5-6"), model("claude-haiku-5-5")] } },
    );
    expect(await started(double).models()).toEqual({ models: [choice("claude-code", "claude-sonnet-5-6"), choice("claude-code", "claude-haiku-5-5")], unreadable: [] });
    expect(double.asked).toEqual([undefined, "claude-code"]);
  });

  it.each([
    ["бросает", async () => { throw new Error("HOST-SECRET"); }],
    ["молчит дольше срока", () => new Promise<Answer>(() => undefined)],
    ["сообщает об ошибке загрузки", async () => ({ models: [model("m")], modelLoadError: { code: "boom" } })],
    ["отвечает не по SDK", async () => ({ models: "x" }) as never],
  ])("провайдер %s — он среди непрочитанных, остальные читаются", async (_label, broken) => {
    const double = sdk(
      [{ id: "claude-code", available: true }, { id: "pi", available: true }],
      { "claude-code": { models: [model("claude-sonnet-5-6")] }, pi: broken },
    );
    expect(await started(double).models()).toEqual({ models: [choice("claude-code", "claude-sonnet-5-6")], unreadable: ["pi"] });
  });

  it("перечень провайдеров не получен либо участок не запущен — null", async () => {
    const failing = { system: { executionOptions: async () => { throw new Error("x"); } } };
    expect(await started(failing as never).models()).toBeNull();
    expect(await createModelCatalog().models()).toBeNull();
  });
});

describe("вызов публикации с ячейкой каталога", () => {
  const providers = [{ id: "claude-code", available: true }];
  const answers = { "claude-code": { models: [model("claude-sonnet-5-6")] } };
  const evidence = ownerChannel().panel();

  it("profile.publish: каталог виден только во время своего execute, после — ячейка пуста, и после отказа тоже", async () => {
    const seen: unknown[] = [];
    const double = sdk(providers, answers);
    const catalog = started(double, () => (seen.push(catalog.cell()), { status: "ok" }) as never);
    await catalog.execute({ name: "profile.publish" }, evidence);
    expect(seen).toEqual([{ models: [choice("claude-code", "claude-sonnet-5-6")], unreadable: [] }]);
    expect(catalog.cell()).toBeUndefined();

    const throwing = started(double, () => {
      throw new Error("boom");
    });
    await expect(throwing.execute({ name: "profile.publish" }, evidence)).rejects.toThrow("boom");
    expect(throwing.cell()).toBeUndefined();
  });

  it.each(["pipeline.run.create", "pipeline.run.start", "pipeline.run.resume", "project.scheme.compose"])("%s публикует профили заявки — каталог в ячейке", async (name) => {
    const seen: unknown[] = [];
    const catalog = started(sdk(providers, answers), () => (seen.push(catalog.cell()), { status: "ok" }) as never);
    await catalog.execute({ name }, evidence);
    expect(seen).toEqual([{ models: [choice("claude-code", "claude-sonnet-5-6")], unreadable: [] }]);
  });

  it("прочие команды идут в execute без чтения хоста", async () => {
    const double = sdk(providers, answers);
    const execute = vi.fn(() => ({ status: "ok" }) as never);
    await started(double, execute).execute({ name: "profile.edit" }, evidence);
    expect([double.asked, execute.mock.calls]).toEqual([[], [[{ name: "profile.edit" }, evidence]]]);
  });

  it("вызывающий ушёл, пока читали каталог: команда не исполняется, отказ временный, ячейка пуста", async () => {
    const execute = vi.fn(() => ({ status: "ok" }) as never);
    const catalog = started(sdk(providers, answers), execute);
    expect(await catalog.execute({ name: "profile.publish" }, evidence, () => true))
      .toMatchObject({ status: "rejected", error: { code: "catalog_unavailable", retryable: true } });
    expect([execute.mock.calls, catalog.cell()]).toEqual([[], undefined]);
  });

  it("перечень не получен — execute зовётся с пустой ячейкой", async () => {
    const seen: unknown[] = [];
    const catalog = started({ system: { executionOptions: async () => { throw new Error("x"); } } } as never, () => (seen.push(catalog.cell()), { status: "rejected" }) as never);
    await catalog.execute({ name: "profile.publish" }, evidence);
    expect(seen).toEqual([undefined]);
  });

  it("до фазы transports команда не исполняется", async () => {
    await expect(createModelCatalog().execute({ name: "profile.publish" }, evidence)).rejects.toThrow("model_catalog_not_started");
  });
});

it("обёртка знакомства доносит сигнал отмены до команды", async () => {
  const introduce = vi.fn(async () => ({ status: "ok" }));
  const routes = createModelCatalog().introductionRoutes({ introduce });
  const cancelled = () => false;
  const { signal } = new AbortController();
  for (const map of [true, false]) {
    const raw = { payload: { map, review: false } };
    await (routes.introduce as (...args: unknown[]) => unknown)(raw, "канал", cancelled, signal);
    expect(introduce).toHaveBeenLastCalledWith(raw, "канал", cancelled, signal);
  }
});
