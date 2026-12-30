// Creating a campaign with its first contract and one requirement (card P5-09). The form only collects the fields and shows
// the server's answer: every rule is checked by campaign.create. The shell mounts it later.
import { useRef, useState, type FormEvent } from "react";
import { useUnheard } from "./unheard.ts";
import type { ResultStatus } from "../../core/application/result.ts";
import { commandIdSpent, newCommandId } from "../command-id.ts";
import { ru } from "../i18n/ru.ts";
import { NotSent } from "../not-sent.ts";
import { createTranslator } from "../i18n/translator.ts";

export interface CampaignInput {
  readonly projectId: string;
  readonly title: string;
  readonly goal: string;
  readonly basis: string;
  readonly contract: {
    readonly purpose: string;
    readonly scenarios: readonly string[];
    readonly configurations: readonly string[];
    readonly delivery: string;
    readonly authority: string;
    readonly exclusions: readonly string[];
    readonly acceptance: readonly string[];
  };
  readonly requirement: { readonly code: string; readonly text: string };
}

export type CampaignAnswer =
  | { readonly ok: true; readonly campaignId: string }
  | { readonly ok: false; readonly code: string; readonly status: ResultStatus; readonly retryable: boolean };

export interface CampaignFormPort {
  /**
   * `commandId` (UUIDv7) belongs to these values: the port sends it as the `command_id`, so that a repeat after a lost
   * answer gets the outcome of the first command instead of a second campaign. A refusal carries `status`, `code` and
   * `retryable` of the command result. When there is no answer of the command the port rejects: the id stays. A rejection
   * with `NotSent` (the passphrase was cancelled, the signing session did not open) says the command never left (D914).
   */
  create(input: CampaignInput, commandId: string): Promise<CampaignAnswer>;
}

const catalogue: Readonly<Record<string, string>> = ru;
const t = createTranslator(catalogue, { strict: false });

/** The text of the refusal code, or the code itself when the catalogue has no parameterless text for it. */
function refusalText(code: string): string {
  const own = catalogue[`error.${code}`];
  return own !== undefined && !own.includes("{") ? own : t("campaigns.refused", { code });
}

const FIELDS = [
  ["title", "input"], ["goal", "textarea"], ["purpose", "textarea"], ["scenarios", "textarea"], ["configurations", "textarea"],
  ["delivery", "input"], ["authority", "input"], ["exclusions", "textarea"], ["acceptance", "textarea"], ["code", "input"],
  ["text", "textarea"], ["basis", "textarea"],
] as const;
type Values = Record<(typeof FIELDS)[number][0], string>;
const EMPTY = Object.fromEntries(FIELDS.map(([name]) => [name, ""])) as Values;

const lines = (value: string): string[] => value.split("\n").map((line) => line.trim()).filter((line) => line !== "");

const inputOf = (projectId: string, v: Values): CampaignInput => ({
  projectId, title: v.title, goal: v.goal, basis: v.basis,
  contract: {
    purpose: v.purpose, scenarios: lines(v.scenarios), configurations: lines(v.configurations), delivery: v.delivery,
    authority: v.authority, exclusions: lines(v.exclusions), acceptance: lines(v.acceptance),
  },
  requirement: { code: v.code, text: v.text },
});

/** `spent`: the server keeps this answer under the command id, so the next attempt needs a new one. */
type Outcome = { readonly kind: "created" } | { readonly kind: "refused" | "unconfirmed"; readonly message: string; readonly spent: boolean };

const unconfirmed = (): Outcome => ({ kind: "unconfirmed", message: t("campaigns.failed"), spent: false });

const filled = (value: unknown): value is string => typeof value === "string" && value !== "";

const REFUSED: ReadonlySet<unknown> = new Set<ResultStatus>(["rejected", "conflict", "unknown"]);

/** The port is not trusted to keep its type: anything but the two shapes of an answer confirms nothing. */
function outcomeOf(answer: unknown): Outcome {
  const { ok, campaignId, code, status, retryable } = (answer ?? {}) as Record<string, unknown>;
  if (ok === true && filled(campaignId)) return { kind: "created" };
  if (ok !== false || !filled(code) || !REFUSED.has(status) || typeof retryable !== "boolean") return unconfirmed();
  // The command may have been applied: the outcome is unknown, or an earlier command already holds this id.
  if (status === "unknown" || code === "command_id_reused") return unconfirmed();
  const error = { code, i18n_key: `error.${code}`, params: {}, retryable };
  return { kind: "refused", message: refusalText(code), spent: commandIdSpent({ status: status as ResultStatus, error }) };
}

/**
 * One command id per set of values. It lives until the server keeps an answer under it: after a kept refusal the same id
 * would only return that refusal (ADR-0006 §1), so the next attempt is a new command (D908, D914).
 */
function useCommandIds() {
  const ids = useRef(new Map<string, string>());
  return {
    of(input: CampaignInput): string {
      const key = JSON.stringify(input);
      const id = ids.current.get(key) ?? newCommandId();
      ids.current.set(key, id);
      return id;
    },
    spent: (input: CampaignInput) => void ids.current.delete(JSON.stringify(input)),
  };
}

export function CampaignForm({ projectId, port }: { readonly projectId: string; readonly port: CampaignFormPort }) {
  const [values, setValues] = useState(EMPTY);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  // The state is applied after the handler returns: the ref stops a second submit that comes before that.
  const inFlight = useRef(false);
  const commandIds = useCommandIds();
  const created = outcome?.kind === "created";
  const { earlier, leave, heard } = useUnheard(port);

  const settle = (input: CampaignInput, next: Outcome | undefined) => {
    // A created campaign closes the form for good: the latch stays taken.
    inFlight.current = next?.kind === "created";
    if (next?.kind === "created") setValues(EMPTY);
    if (next !== undefined && next.kind !== "created" && next.spent) commandIds.spent(input);
    if (next !== undefined) leave(input.title, next.kind === "created" ? t("campaigns.created") : next.message);
    setSending(false);
    setOutcome(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setOutcome(undefined);
    heard();
    const input = inputOf(projectId, values);
    // The executor turns a synchronous throw of the port into a rejection.
    new Promise((resolve) => resolve(port.create(input, commandIds.of(input))))
      .then(outcomeOf)
      .catch((error: unknown) => (error instanceof NotSent ? undefined : unconfirmed()))
      .then((next) => settle(input, next));
  };

  return (
    <form onSubmit={submit} aria-label={t("campaigns.form.heading")}>
      {FIELDS.map(([name, Control]) => (
        <label key={name}>
          {t(`campaigns.form.${name}`)}
          <Control name={name} value={values[name]} maxLength={name === "title" ? 200 : undefined} readOnly={sending || created}
            onChange={(e) => setValues((current) => ({ ...current, [name]: e.target.value }))} />
        </label>
      ))}
      <button type="submit" disabled={sending || created}>{t("campaigns.form.submit")}</button>
      {earlier.map((line, at) => <p key={at} role="status" data-part="earlier">{t("campaigns.earlier", line)}</p>)}
      {outcome?.kind === "created" ? <p role="status">{t("campaigns.created")}</p> : null}
      {outcome !== undefined && outcome.kind !== "created" ? <p role="alert" data-part="refusal">{outcome.message}</p> : null}
    </form>
  );
}
