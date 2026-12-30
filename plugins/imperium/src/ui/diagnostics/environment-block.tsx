// «Среда»: the records of this start apart from the history. The mode and its label are the server's words; the label of
// a mode is the one rule of the approval marks, not a rule of the screen.
import { approvalLabel } from "../../core/application/assurance/approval.ts";
import { catalogueText } from "../refusal-text.ts";
import { formatDate } from "../i18n/format.ts";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import { Block } from "./block.tsx";
import { fieldsOf, type DiagTranslator, type Fields } from "./text.ts";

/** A reason or an unverified item by its words; an unknown code stays visible as a code. */
function reasonText(t: DiagTranslator, code: string): string {
  const [head, name] = code.split(":", 2) as [string, string?];
  const words = catalogueText(t, `diag.reason.${head}`, name === undefined ? {} : { name });
  return words ?? t("diag.reason.other", { code });
}
const unverifiedText = (t: DiagTranslator, code: string): string => catalogueText(t, `diag.unverified.${code}`) ?? t("diag.unverified.other", { code });

function words(t: DiagTranslator, codes: unknown, say: (t: DiagTranslator, code: string) => string): string {
  if (!Array.isArray(codes)) return t("diag.unknown");
  return codes.length === 0 ? t("diag.none") : codes.map((code) => say(t, String(code))).join("; ");
}

/** `bare` — without rituals nothing is confirmed, so no label of the confirmation stands beside the mode (D1193). */
function modeOf(t: DiagTranslator, envMode: unknown, bare: boolean): string {
  if (envMode !== "P" && envMode !== "G") return t("diag.env.modeUnknown");
  const mode = t("diag.env.mode", { mode: t(envMode === "P" ? "diag.env.modeP" : "diag.env.modeG") });
  if (bare) return mode;
  const label = approvalLabel(envMode).level === "advisory" ? t("diag.env.advisory") : t("diag.env.guaranteed");
  return `${mode}, ${label}`;
}

function Record({ t, record, timeZone }: { readonly t: DiagTranslator; readonly record: Fields; readonly timeZone: string | undefined }) {
  const { hostId, envMode, isolation, at } = record;
  const unasked = useConfirmFree();
  return (
    <li>
      <p>{t("diag.env.host", { host: String(hostId) })}: {modeOf(t, envMode, unasked)}</p>
      <p>{t("diag.env.isolation", { value: typeof isolation === "string" ? isolation : t("diag.unknown") })}</p>
      {record["current"] === true ? (
        <>
          <p>{t("diag.env.reasons", { value: words(t, record["reasons"], reasonText) })}</p>
          <p>{t("diag.env.unverified", { value: words(t, record["unverified"], unverifiedText) })}</p>
        </>
      ) : null}
      <p>{t("diag.env.at", { value: typeof at === "number" && Number.isFinite(at) ? formatDate(at, timeZone) : t("diag.unknown") })}</p>
    </li>
  );
}

function List({ t, part, title, note, records, timeZone }: {
  readonly t: DiagTranslator;
  readonly part: string;
  readonly title: string;
  readonly note?: string;
  readonly records: readonly Fields[];
  readonly timeZone: string | undefined;
}) {
  if (records.length === 0) return null;
  return (
    <div data-part={part}>
      <h4>{title}</h4>
      {note === undefined ? null : <p data-part="muted">{note}</p>}
      <ul>{records.map((record) => <Record key={String(record["hostId"])} t={t} record={record} timeZone={timeZone} />)}</ul>
    </div>
  );
}

function Records({ t, records, pending, timeZone }: {
  readonly t: DiagTranslator;
  readonly records: readonly Fields[];
  readonly pending: unknown;
  readonly timeZone: string | undefined;
}) {
  const of = (current: boolean | null) => records.filter((record) => record["current"] === current);
  const unmarked = records.filter((record) => typeof record["current"] !== "boolean");
  return (
    <>
      {pending === true ? <p role="status">{t("diag.env.pending")}</p> : null}
      {typeof pending === "boolean" ? null : <p>{t("diag.env.pendingUnknown")}</p>}
      {pending === false && of(true).length === 0 && unmarked.length === 0 ? <p role="alert">{t("diag.env.missing")}</p> : null}
      <List t={t} part="current" title={t("diag.env.current")} records={of(true)} timeZone={timeZone} />
      <List t={t} part="unmarked" title={t("diag.env.unmarked")} records={unmarked} timeZone={timeZone} />
      <List t={t} part="history" title={t("diag.env.history")} note={t("diag.env.stale")} records={of(false)} timeZone={timeZone} />
    </>
  );
}

export function EnvironmentBlock({ t, environment, pending, timeZone }: {
  readonly t: DiagTranslator;
  readonly environment: unknown;
  readonly pending: unknown;
  readonly timeZone: string | undefined;
}) {
  const records = Array.isArray(environment) && environment.every((row) => fieldsOf(row) !== null) ? (environment as Fields[]) : null;
  return (
    <Block t={t} name="environment" title={t("diag.block.environment")} value={environment}>
      {records === null ? <p>{t("diag.env.unknown")}</p> : <Records t={t} records={records} pending={pending} timeZone={timeZone} />}
    </Block>
  );
}
