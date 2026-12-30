// «Удержание»: the block of T1524 while effects are held; released or unread is said here, so the block never just
// disappears. Broken rows are apart: they do not leave even after the release.
import type { ProjectsPort, RosterPort, S1Port, SafetyPort } from "../ports.ts";
import { HoldSection } from "../s1/safety-slice.tsx";
import { FocusKeeper } from "../shell/focus-keeper.tsx";
import { Block } from "./block.tsx";
import { fieldsOf, type DiagTranslator } from "./text.ts";
import { s1T } from "../s1/text.ts";

function Released({ t, hold }: { readonly t: DiagTranslator; readonly hold: Readonly<Record<string, unknown>> }) {
  const { held, pending, unknown } = hold;
  if (held !== false || typeof pending !== "number" || typeof unknown !== "number") return <p>{t("diag.unknown")}</p>;
  return (
    <>
      <p>{t("diag.hold.released")}</p>
      <p>{s1T("s1.hold.counts", { pending, unknown })}</p>
    </>
  );
}

function unreadableOf(t: DiagTranslator, rows: unknown): string {
  if (!Array.isArray(rows)) return t("diag.unknown");
  return rows.length === 0 ? t("diag.none") : rows.map(String).join(", ");
}

export function HoldPart({ t, diagnostics, port, safety, roster, projects }: {
  readonly t: DiagTranslator;
  readonly diagnostics: unknown;
  readonly port: S1Port;
  readonly safety: SafetyPort;
  readonly roster: Pick<RosterPort, "agents">;
  /** Names the projects in the release window (D1085). */
  readonly projects?: Pick<ProjectsPort, "list"> | undefined;
}) {
  const raw = fieldsOf(diagnostics)?.["hold"];
  const hold = fieldsOf(raw) ?? {};
  return (
    <Block t={t} name="hold" title={t("diag.block.hold")} value={raw === undefined ? {} : raw}>
      {/* The release takes its button away: the title of the block takes the focus it held (T1537). */}
      <FocusKeeper to="h3">
        {hold["held"] === true
          ? <HoldSection port={port} safety={safety} roster={roster} projects={projects} diagnostics={diagnostics} />
          : <Released t={t} hold={hold} />}
      </FocusKeeper>
      <p>{t("diag.hold.unreadable", { value: unreadableOf(t, hold["unreadable"]) })}</p>
    </Block>
  );
}
