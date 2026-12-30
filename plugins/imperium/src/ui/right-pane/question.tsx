// Вопрос сверки без кнопок ответа (срез S1, P4-06b): что спрашивают, какие треды найдены и почему ответить отсюда нельзя.
import type { ReactNode } from "react";
import { reasons } from "../i18n/ru/pipeline.ts";
import type { AttentionItem } from "./ports.ts";
import type { RightTranslator } from "./tab-frame.tsx";

/** Вопроса в записи может не быть: тогда подпись по виду намерения. */
export function questionText(t: RightTranslator, item: AttentionItem): string {
  if (item.pipeline !== undefined) return `${item.text}. ${(reasons as Readonly<Record<string, string>>)[item.pipeline.reason] ?? item.pipeline.reason}`;
  if (item.text !== "") return item.text;
  return t(item.reconcile?.intentKind === "send" ? "right.queue.sendText" : "right.queue.spawnText");
}

/** The threads found and the reason there is nothing to press. */
export function readOnlyAnswer(t: RightTranslator, item: AttentionItem): ReactNode {
  if (item.pipeline !== undefined) return <p data-part="readonly">{t("right.queue.pipelineAnswer")}</p>;
  const found = item.reconcile?.candidates ?? [];
  return (
    <>
      {found.length === 0 ? null : (
        <div>
          <p data-part="meta">{t("right.queue.candidates")}</p>
          <ul>
            {found.map((candidate) => <li key={`${candidate.nodeId}/${candidate.threadId}`}>{`${candidate.nodeId} / ${candidate.threadId}`}</li>)}
          </ul>
        </div>
      )}
      <p data-part="readonly">{t("right.queue.readOnly")}</p>
    </>
  );
}
