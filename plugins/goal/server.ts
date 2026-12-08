import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  editInput,
  editionSchema,
  rootInput,
  versionInput,
  key,
} from "./src/core/brief";
import { BriefStore } from "./src/adapters/bb/brief-store";
import { assertAvailable } from "./src/adapters/bb/root";

import { Reviews } from "./src/adapters/bb/review-thread";
import { reportSchema, reviewSchema } from "./src/core/brief-review";
import { stageReport } from "./src/core/stage-progress";
import { StageReports } from "./src/adapters/bb/stage-reports";
import { BriefExecution } from "./src/adapters/bb/execute-brief";
import { Decisions } from "./src/adapters/bb/decisions";
import { listAdrs, modelOptions } from "./src/adapters/bb/library";
import { differences, viewSchema } from "./src/core/view";
import { pinSchema } from "./src/core/brief";
const option = z.object({ id: key, label: z.string() });
export const rpcContract = defineRpcContract({
  read: {
    input: rootInput.extend({
      revision: z.number().int().positive().optional(),
    }),
    output: viewSchema,
  },
  card: {
    input: versionInput.extend({ id: key }),
    output: z.object({ revision: z.number(), content: z.string() }),
  },
  adrs: { input: z.object({}), output: z.array(pinSchema) },
  models: {
    input: rootInput.extend({ providerId: key.optional() }),
    output: z.object({ providers: z.array(option), models: z.array(option) }),
  },
  execute: { input: versionInput, output: z.null() },
  present: { input: versionInput, output: z.null() },
  requestReview: { input: versionInput, output: reviewSchema },
  reconcile: { input: versionInput, output: reviewSchema.nullable() },
  save: { input: editInput, output: editionSchema },
});
// SDK 0.6.216 predates the host-verified context for thread panels.
type PanelRpcContext = ExperimentalPluginRpcHandlerContext & {
  readonly experimental_threadPanel?: { readonly threadId: string };
};

function inThreadPanel<I extends { threadId: string }, R>(
  handle: (input: I, ctx: PanelRpcContext) => R,
) {
  return (input: I, ctx: PanelRpcContext) => {
    if (
      !ctx.experimental_threadPanel ||
      ctx.experimental_threadPanel.threadId !== input.threadId
    )
      throw new experimental_PluginRpcRefusal({
        code: "forbidden",
        message: "Для этого действия нужна панель текущего треда в локальном BB Desktop с поддержкой проверки треда.",
      });
    return handle(input, ctx);
  };
}

export default function plugin(bb: BbPluginApi) {
  const store = new BriefStore(bb.storage.database());
  const reports = new StageReports(bb.storage.database());
  const execution = new BriefExecution(bb.storage.database(), store);
  const decisions = new Decisions(bb.storage.database(), store);
  const lifecycle = new AbortController();
  bb.onDispose(() => lifecycle.abort());
  const changed = (threadId: string) =>
    bb.realtime.publish("brief", { threadId });
  const reviews = new Reviews(bb, store, changed);
  void reviews.restore().catch((e) => bb.log.error(String(e)));
  const read = ({
    threadId,
    revision,
  }: {
    threadId: string;
    revision?: number;
  }) => {
    const current = store.read(threadId);
    const shown =
      revision === undefined ? current : store.read(threadId, revision);
    const dispatch = shown && execution.status(threadId, shown.revision);
    return {
      progress: shown && dispatch ? reports.list(threadId, shown.revision, shown.brief) : [],
      current,
      shown,
      execution: dispatch,
      previous:
        shown && shown.revision > 1
          ? store.read(threadId, shown.revision - 1)
          : null,
      review: shown ? reviews.get(threadId, shown.revision) : null,
      decision: shown ? decisions.get(threadId, shown.revision) : null,
    };
  };
  async function save({
    threadId,
    expectedRevision,
    brief,
  }: z.infer<typeof editInput>) {
    await assertAvailable(bb, threadId);
    const edition = store.save(threadId, expectedRevision, brief);
    bb.realtime.publish("brief", { threadId });
    return edition;
  }
  bb.rpc.register(rpcContract, {
    read: inThreadPanel(read),
    save: inThreadPanel(save),
    card: inThreadPanel(async ({ threadId, revision, id }) => {
      const edition = store.read(threadId, revision);
      if (
        !edition ||
        ![
          ...edition.brief.adrs,
          ...edition.brief.stages.flatMap((s) => s.adrs),
        ].some((p) => p.id === id)
      )
        throw new Error("ADR не закреплён в этой версии.");
      const { spec } = await bb.sdk.plugins.callRpc({
        pluginId: "specs",
        method: "specs_get",
        input: { idOrSlug: id },
        outputSchema: z.object({
          spec: z.object({
            id: key,
            revision: z.number(),
            content: z.string(),
          }),
        }),
      });
      if (spec.id !== id) throw new Error("Specs вернул другую карточку.");
      return { revision: spec.revision, content: spec.content };
    }),
    adrs: () => listAdrs(bb),
    models: inThreadPanel(({ threadId, providerId }) =>
      modelOptions(bb, threadId, providerId),
    ),
    execute: inThreadPanel(async ({ threadId, revision }) => {
      await assertAvailable(bb, threadId);
      try {
        await execution.send(bb, threadId, revision);
      } finally {
        changed(threadId);
      }
      return null;
    }),
    present: inThreadPanel(async ({ threadId, revision }, ctx) => {
      const view = read({ threadId, revision });
      if (!view.shown || !view.review?.report || !view.review.threadId)
        throw new Error("Сначала нужен отчёт для этой версии.");
      const edition = view.shown,
        report = view.review.report,
        reviewerThread = view.review.threadId;
      await decisions
        .present(threadId, revision, async () => {
          changed(threadId);
          const answer = await bb.ui.requestInput(
            {
              threadId: reviewerThread,
              rendererId: "brief-response",
              title: "Бриф v" + revision,
              timeoutMs: 300000,
              payload: {
                revision,
                brief: edition.brief,
                report,
                fallback: view.review?.fallback ?? null,
                changes: differences(view).map((change) => change.field),
              },
            },
            {
              signal: AbortSignal.any([
                ctx.experimental_signal,
                lifecycle.signal,
              ]),
            },
          );
          if (answer.outcome === "cancelled") return "cancelled";
          const value = z
            .object({
              revision: z.literal(revision),
              acknowledged: z.literal(true),
            })
            .strict()
            .parse(answer.value);
          return value.acknowledged ? "submitted" : "cancelled";
        })
        .finally(() => {
          if (!lifecycle.signal.aborted) changed(threadId);
        });
      return null;
    }),
    requestReview: inThreadPanel(async ({ threadId, revision }) => {
      await assertAvailable(bb, threadId);
      return reviews.request(threadId, revision);
    }),
    reconcile: inThreadPanel(({ threadId, revision }) =>
      reviews.recover(threadId, revision),
    ),
  });
  bb.agents.registerTool({
    name: "goal_open",
    description: "По команде /mg открыть панель Makosh Goal в текущем треде.",
    parameters: z.object({}).strict(),
    execute: (_, { threadId }) => {
      if (!threadId) throw new Error("Для открытия панели нужен тред BB.");
      bb.realtime.publish("goal-open", threadId);
      return "Запрос на открытие панели Makosh Goal отправлен.";
    },
  });
  bb.agents.registerTool({
    name: "goal_review_report",
    description:
      "Передать проверку конкретной редакции только из назначенного треда.",
    parameters: z
      .object({
        assignment: key,
        revision: z.number().int().positive(),
        report: reportSchema,
      })
      .strict(),
    execute: async ({ assignment, revision, report }, ctx) => {
      if (!ctx.threadId || !ctx.projectId) throw new Error("Нет контекста BB.");
      await reviews.submit(
        assignment,
        revision,
        report,
        ctx.threadId,
        ctx.projectId,
      );
      return "Отчёт сохранён.";
    },
  });
  bb.agents.registerTool({
    name: "goal_revise",
    description:
      "Во время работы над брифом сохраняй ответы владельца из текущего чата. Прочитай goal_brief: при null передай expectedRevision 0, иначе обнови прочитанную редакцию, сохранив остальные поля. Предложения без решения оставляй вопросами.",
    instructions:
      "При работе над целью Makosh Goal через /plan сначала обсуди идею в основном чате. Когда план составлен, перенеси его в бриф через goal_brief и goal_revise в разрешённом для записи режиме. Сохрани результат, границы, этапы, критерии и открытые вопросы из плана. Открой бриф через goal_open и покажи владельцу номер редакции для чтения и правок. Редактирование из чата и панели меняет один бриф: перечитывай его перед каждой правкой. Сохранение брифа, выход из режима планирования и получение ревью сами по себе не запускают реализацию. Когда владелец явно попросит выполнять показанный бриф, перечитай его. Если редакция изменилась, покажи изменения и дождись решения по новой версии; иначе выполняй согласованную редакцию в основном треде.",
    parameters: editInput.omit({ threadId: true }).strict(),
    execute: async (input, ctx) => {
      if (!ctx.threadId || !ctx.projectId) throw new Error("Нет контекста BB.");
      const edition = await save({ ...input, threadId: ctx.threadId });
      if (input.expectedRevision === 0 &&
          JSON.stringify(edition.brief) !== JSON.stringify(input.brief))
        throw new Error("Конфликт версий. Прочитайте текущий бриф.");
      return JSON.stringify(edition);
    },
  });
  bb.agents.registerTool({
    name: "goal_stage_progress",
    description: "Прочитать этапы запущенной редакции текущего треда, последние результаты и номера попыток.",
    parameters: versionInput.omit({ threadId: true }).strict(),
    execute: ({ revision }, ctx) => {
      if (!ctx.threadId) throw new Error("Нет текущего треда.");
      return JSON.stringify(read({ threadId: ctx.threadId, revision }).progress);
    },
  });
  bb.agents.registerTool({
    name: "goal_stage_report",
    description: "Записать результат проверки этапа текущего треда. Нумерация этапов и попыток начинается с 1. Укажи фактическое свидетельство проверки.",
    parameters: stageReport,
    execute: (input, ctx) => {
      const threadId = ctx.threadId;
      const edition = threadId && store.read(threadId);
      if (!threadId || !edition || edition.revision !== input.revision ||
          execution.status(threadId, input.revision) !== "sent")
        throw new Error("Нужна текущая запущенная редакция.");
      reports.save(threadId, input, edition.brief);
      changed(threadId);
      return "Результат этапа сохранён.";
    },
  });
  bb.agents.registerTool({
    name: "goal_brief",
    description: "Прочитать бриф и его версию в текущем треде.",
    parameters: z.object({}),
    execute: (_, ctx) =>
      JSON.stringify(ctx.threadId ? store.read(ctx.threadId) : null),
  });
}
