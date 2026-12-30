// Обзор «что мешает / что подтверждено» (P4-06): счётчики и причины, без процента и полосы готовности.
import type { Overview } from "./ports.ts";
import type { RightTranslator } from "./tab-frame.tsx";

export function OverviewSection({ t, overview }: { readonly t: RightTranslator; readonly overview: Overview }) {
  const { confirmed, total, blockers } = overview;
  return (
    <section data-part="overview" aria-label={t("right.overview.title")}>
      <p><b>{blockers.length === 0 ? t("right.overview.noBlockers") : t("right.overview.blockers", { count: blockers.length })}</b></p>
      {blockers.length === 0 ? null : (
        <ul>
          {blockers.map((blocker) => (
            <li key={blocker.taskId}>
              {`${blocker.taskId} · ${blocker.title}`}
              <span data-part="meta">{(t as (key: string) => string)(`status.blockReason.${blocker.blockReason}`)}</span>
            </li>
          ))}
        </ul>
      )}
      <p>{total === 0 ? t("right.overview.noRequirements") : t("right.overview.confirmed", { confirmed, total })}</p>
      {total === 0 ? null : <p data-part="meta">{t("right.overview.counted")}</p>}
    </section>
  );
}
