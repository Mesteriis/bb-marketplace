// What the owner is shown of a task before he confirms or accepts: the criteria with their state, the passed run and what
// the executor says (D1046). The panel «Задача» and the acceptance window of a card show the same.
import type { Claim, TaskSeen } from "./task-facts.ts";
import type { S1Translator } from "./text.ts";

export function Criteria({ t, seen, compact = false, inlineEmpty = false }: { readonly inlineEmpty?: boolean; readonly compact?: boolean; readonly t: S1Translator; readonly seen: TaskSeen }) {
  const rows = seen.criteria;
  const passed = seen.check === "done" && seen.runNo !== null ? <p data-part="meta">{t("s1.check.passed", { run: seen.runNo })}</p> : null;
  if (compact && rows?.length === 0) return passed;
  const body = () => {
    if (rows === null) return <p data-part="meta">{t("s1.criteria.reason.unconnected")}</p>;
    // On review and after it an empty list means the owner accepts by the report alone (D1184).
    const looks = seen.phase === "review" || seen.phase === "accepted";
    if (rows.length === 0) return <p data-part="meta">{t(looks ? "s1.criteria.ownerLooks" : "s1.criteria.empty")}</p>;
    return (
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row.text === "" ? row.id : row.text} — <span data-part="criterion-state">{t(`s1.criteria.${row.state}`)}</span>
          </li>
        ))}
      </ul>
    );
  };
  if (inlineEmpty && rows?.length === 0) return <>{body()}{passed}</>;
  return (
    <details data-section="criteria" open>
      <summary>{t("s1.criteria.title")}</summary>
      <div data-part="section-body">
        {body()}
        {passed}
      </div>
    </details>
  );
}

/** What the executor says of the work. */
export function claimText(t: S1Translator, claim: Claim | null): string {
  if (claim === null) return t("s1.claim.none");
  if (claim.corrupt) return t("s1.claim.corrupt");
  return claim.summary === null ? t("s1.claim.empty") : t("s1.claim.text", { summary: claim.summary });
}

/** The report of the current attempt, and apart from it the one of an earlier attempt when there is no other (T1564). */
export function Claims({ t, seen }: { readonly t: S1Translator; readonly seen: TaskSeen }) {
  return (
    <>
      <p data-part="claim">{claimText(t, seen.claim)}</p>
      {seen.previousClaim === undefined ? null : <p data-part="claim-previous">{t("s1.claim.previous", { report: claimText(t, seen.previousClaim) })}</p>}
    </>
  );
}
