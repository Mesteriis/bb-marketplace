import React, { useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_useThread,
  useBbNavigate,
  useComposers,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type ExperimentalPanelController,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import type { rpcContract } from "./server";
import { registerGoalOpenListener } from "./src/adapters/bb/open-panel";
import { BriefPanel } from "./src/ui/BriefPanel";
import { reportSchema } from "./src/core/brief-review";
import { briefSchema, type Pin } from "./src/core/brief";
import { fieldLabels, type View } from "./src/core/view";
import { Button } from "./components/ui/button";

function DiscussBrief({ threadId }: { threadId: string }) {
  const composers = useComposers();
  const navigate = useBbNavigate();
  function discuss() {
    const target = composers.find(
      ({ scope }) => scope.kind === "thread" && scope.threadId === threadId,
    );
    if (target) target.focus();
    else navigate.toThread(threadId);
  }
  return (
    <Button size="sm" className="flex-1" variant="outline" onClick={discuss}>
      Обсудить в чате
    </Button>
  );
}

function ThreadBrief({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>(),
    navigate = useBbNavigate();
  const [state, setState] = useState<View | null>(null),
    [error, setError] = useState("");
  const connection = useRealtimeConnectionState();
  const { thread } = experimental_useThread(threadId);
  const selected = useRef<number | undefined>(undefined),
    sequence = useRef(0);
  async function refresh() {
    const seq = ++sequence.current;
    try {
      const response = await rpc.call("read", {
        threadId,
        ...(selected.current === undefined
          ? {}
          : { revision: selected.current }),
      });
      if (seq === sequence.current) {
        setState(response);
        setError("");
      }
    } catch (e) {
      if (seq === sequence.current) setError(String(e));
    }
  }
  useEffect(() => {
    if (connection === "connected") void refresh();
    return () => {
      sequence.current++;
    };
  }, [threadId, rpc, connection]);
  useRealtime("brief", (ev) => {
    if ((ev as { threadId?: string })?.threadId === threadId) void refresh();
  });
  return (
    <>
      {error && (
        <p role="alert">
          {error} <button onClick={refresh}>Повторить</button>
        </p>
      )}
      {state ? (
        <BriefPanel
          state={state}
          title={thread?.title ?? undefined}
          save={async (expectedRevision, brief) => {
            try {
              const result = await rpc.call("save", {
                threadId,
                expectedRevision,
                brief,
              });
              selected.current = undefined;
              if (
                expectedRevision === 0 &&
                JSON.stringify(result.brief) !==
                  JSON.stringify(briefSchema.parse(brief))
              )
                throw new Error(
                  "Цель уже создана. Сравните с сохранённой версией.",
                );
              return result;
            } finally {
              await refresh();
            }
          }}
          show={(revision) => {
            selected.current =
              revision === state.current?.revision ? undefined : revision;
            void refresh();
          }}
          models={(providerId) =>
            rpc.call("models", {
              threadId,
              ...(providerId ? { providerId } : {}),
            })
          }
          adrs={() => rpc.call("adrs", {})}
          request={async (revision) => {
            await rpc.call("requestReview", { threadId, revision });
            await refresh();
          }}
          reconcile={async (revision) => {
            await rpc.call("reconcile", { threadId, revision });
            await refresh();
          }}
          execute={async (revision) => {
            try { await rpc.call("execute", { threadId, revision }); }
            finally { await refresh(); }
          }}
          resumeTeam={async (revision) => {
            try { await rpc.call("resumeTeam", { threadId, revision }); }
            finally { await refresh(); }
          }}
          resumeStage={async (revision, stage, attempt, answer) => {
            try { await rpc.call("resumeStage", { threadId, revision, stage, attempt, answer }); }
            finally { await refresh(); }
          }}
          decision={async (revision) => {
            await rpc.call("present", { threadId, revision });
            await refresh();
          }}
          card={(revision, id) => rpc.call("card", { threadId, revision, id })}
          openReviewer={(id) => navigate.toThread(id)}
          discuss={<DiscussBrief threadId={threadId} />}
        />
      ) : (
        !error && <p>Загрузка брифа…</p>
      )}
    </>
  );
}
const formPayload = z.object({
  revision: z.number(),
  brief: briefSchema,
  report: reportSchema,
  fallback: z.string().nullable(),
  changes: z.array(
    z.union([
      z.string(),
      z.object({ field: z.string() }).transform((v) => v.field),
    ]),
  ),
});
function ResponseForm({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const value = formPayload.safeParse(interaction.payload);
  if (!value.success)
    return (
      <p role="alert">
        Не удалось прочитать редакцию брифа.{" "}
        <button onClick={cancel}>Закрыть</button>
      </p>
    );
  const { revision, brief, report, fallback, changes } = value.data;
  const pins = (items: Pin[]) =>
    items.map((p) => p.title + " · v" + p.revision).join(", ");
  const sections = [
    ...(["scope", "criteria", "assumptions", "questions"] as const).map((k) => [
      fieldLabels[k],
      brief[k],
    ]),
    ["Проверки", brief.checks.join(", ")],
    ["ADR цели", pins(brief.adrs)],
    ["Ревью брифа", [brief.providerId, brief.model].filter(Boolean).join(" · ")],
    ...(brief.team ? [
      ["Исполнитель", brief.team.worker.providerId + " · " + brief.team.worker.model],
      ["Ревьюер этапа", brief.team.reviewer.providerId + " · " + brief.team.reviewer.model],
      ["Финальная приёмка", "Модель главного треда"],
    ] : []),
  ];
  return (
    <section className="space-y-2 p-2">
      <h3>Согласование брифа v{revision}</h3>
      <p>{brief.outcome}</p>
      <dl>
        {sections
          .filter(([, v]) => v)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="whitespace-pre-wrap">{value}</dd>
            </div>
          ))}
      </dl>
      {brief.stages.length > 0 && (
        <ol>
          {brief.stages.map((s, i) => (
            <li key={i}>
              {s.name}
              {brief.team && !!s.dependsOn?.length && " · после этапов " + s.dependsOn.join(", ")}
              {s.adrs.length > 0 && " · " + pins(s.adrs)}
            </li>
          ))}
        </ol>
      )}
      <p>
        {report.verdict === "ready"
          ? "Готов к согласованию"
          : "Модель предложила правки"}{" "}
        · {report.reason}
      </p>
      {report.gaps.map((gap, i) => (
        <p key={i}>{gap}</p>
      ))}
      <dl>
        <dt>Перепроверка</dt>
        <dd>{report.counterargument}</dd>
        <dt>Минимальная проверка</dt>
        <dd>{report.check}</dd>
      </dl>
      {fallback && <p>Провайдер сообщил о замене модели на {fallback}</p>}
      {changes.length > 0 && (
        <p>
          Изменились поля · {changes.join(", ")}. Сравнение редакций доступно в
          панели цели.
        </p>
      )}
      <p>
        Ответ сохранится у этой редакции. Подтверждение личности владельца
        ожидается отдельно.
      </p>
      <Button onClick={() => submit({ revision, acknowledged: true })}>
        Записать согласие с v{revision}
      </Button>
      <Button variant="ghost" onClick={cancel}>
        Отмена
      </Button>
    </section>
  );
}
const briefTab = {
  id: "brief",
  context: { kind: "thread" },
  availability: "action",
} as const;

function openGoalPanel(panel: ExperimentalPanelController) {
  return panel.openTab({ tab: briefTab, title: "Makosh Goal" });
}

export default definePluginApp((app) => {
  registerGoalOpenListener(app, openGoalPanel);
  app.composer.customize({
    id: "goal-brief",
    scopes: ["thread"],
    plusMenu: [
      {
        id: "open-brief",
        label: "Makosh Goal",
        description: "Открыть бриф этого треда",
        icon: "Target",
        run: ({ panel }) => {
          openGoalPanel(panel);
        },
      },
    ],
  });
  app.slots.pendingInteraction({
    id: "brief-response",
    component: ResponseForm,
  });
  app.slots.experimental_tab({
    ...briefTab,
    title: "Makosh Goal",
    icon: "Target",
    component: ({ threadId }) => (
      <ThreadBrief key={threadId} threadId={threadId} />
    ),
  });
});
