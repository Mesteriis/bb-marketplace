import { useContext, useEffect, useRef, useState } from "react";
import { TRIAL_EXERCISE, type TrialForm, type TrialOptions, type TrialRequest, type TrialStatus, type TrialWarnings } from "../../core/domain/profile-trial.ts";
import type { RoleSelection } from "../../core/domain/role-resources.ts";
import type { RoleTexts } from "../../core/domain/role-versions.ts";
import type { ModelChoice, RoleView } from "../../core/application/view/roster-read.ts";
import { newCommandId } from "../command-id.ts";
import type { RosterPort, TrialCheck } from "../ports.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { ExecutorThreadContext } from "../s1/previous-thread.tsx";
import { useRead } from "../state/use-read.ts";
import { Action } from "./fields.tsx";
import { refusalText } from "./refusal.ts";
import { serverName } from "./role-resources.tsx";
import type { RosterTranslator } from "./text.ts";

type Model = ModelChoice | undefined;
export interface TrialPreview {
  readonly roleId: string;
  readonly roleRevision?: number | undefined;
  readonly profile?: TrialForm["profile"];
  readonly model?: Model;
  readonly hostId?: string | undefined;
  readonly tools?: readonly string[] | undefined;
  readonly models?: readonly ModelChoice[] | null | undefined;
  readonly useRolePair?: boolean | undefined;
  readonly roleText?: RoleTexts | undefined;
  readonly selected?: RoleSelection | undefined;
}

const sameModel = (a: ModelChoice, b: ModelChoice): boolean => a.providerId === b.providerId && a.modelId === b.modelId;
const working = (trial: TrialStatus | undefined): boolean => trial?.finishedAt === undefined;

function availablePair(input: TrialPreview, options: TrialOptions) {
  if (!input.useRolePair) return undefined;
  return options.candidates.find((pair) =>
    options.hosts.includes(pair.hostId) && input.models?.some((model) => sameModel(model, pair.model)));
}

function defaultHost(options: TrialOptions): string | undefined {
  return options.profileHost || (options.hosts.length === 1 ? options.hosts[0] : undefined);
}

function trialTools(input: readonly string[]): TrialForm["tools"] {
  return input.filter((tool): tool is TrialForm["tools"][number] =>
    tool === "result.report" || tool === "task.transition" || tool === "review.verify");
}

function formOf(input: TrialPreview, options: TrialOptions | undefined): TrialForm | undefined {
  if (!input.roleId || options === undefined) return undefined;
  const preferred = availablePair(input, options);
  const model = preferred?.model ?? input.model;
  const hostId = input.hostId || preferred?.hostId || defaultHost(options);
  if (model === undefined || hostId === undefined) return undefined;
  return { roleId: input.roleId, model, tools: trialTools(preferred?.tools ?? input.tools ?? []), hostId, nodeId: options.nodeId,
    profile: input.profile, roleText: input.roleText, selected: input.selected };
}

function useValidation(port: RosterPort, form: TrialForm | undefined, revision: number | undefined) {
  const serialized = form === undefined ? "" : JSON.stringify(form);
  const key = `${revision ?? ""}:${serialized}`;
  const [checked, setChecked] = useState<{ key: string; check: TrialCheck }>();
  const [retry, retryCheck] = useState(0);
  useEffect(() => {
    if (serialized === "") return;
    let live = true;
    const timer = setTimeout(() => {
      const input = JSON.parse(serialized) as TrialForm;
      const remember = (check: TrialCheck) => { if (live) setChecked({ key, check }); };
      void port.validateTrial!(input, newCommandId()).then(remember, () => remember({ ok: false, code: "unknown" }));
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [port, serialized, key, retry]);
  return { check: checked?.key === key ? checked.check : undefined, reload: () => { setChecked(undefined); retryCheck((n) => n + 1); } };
}

function useTrialStatus(port: RosterPort, id: string | undefined) {
  const read = useRead(id === undefined ? undefined : () => port.trial!(id), "", id ?? "");
  useEffect(() => {
    if (id === undefined || !working(read.data)) return;
    const timer = setInterval(read.load, 1_000);
    return () => clearInterval(timer);
  }, [id, read.data, read.load]);
  return read;
}

function useTrialCommand(port: RosterPort) {
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState<string>();
  const [error, fail] = useState<string>();
  const retry = useRef<{ key: string; commandId: string }>(null);
  const sending = useRef(false);
  const send = async (input: TrialRequest) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    fail(undefined);
    const key = JSON.stringify(input);
    const commandId = retry.current?.key === key ? retry.current.commandId : newCommandId();
    retry.current = { key, commandId };
    try {
      const answer = await port.startTrial!(input, commandId);
      if (answer.ok) setId(answer.id);
      else fail(answer.code);
      if (answer.ok || answer.retryable === false) retry.current = null;
    } catch {
      fail("unknown");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return { busy, error, id, send };
}

function TrialThread({ t, id, useThread }: { readonly t: RosterTranslator; readonly id: string; readonly useThread: UseExecutorThread }) {
  const { open } = useThread(id);
  return <button type="button" onClick={open}>{t("roster.trial.open")}</button>;
}

const when = (time: number) => new Date(time).toLocaleString("ru-RU");

function TrialResult({ t, trial, label }: { readonly t: RosterTranslator; readonly trial: TrialStatus; readonly label: Parameters<RosterTranslator>[0] }) {
  const useThread = useContext(ExecutorThreadContext);
  return <div data-part="trial-result">
    <strong role="status">{t(label)}</strong>
    <p>{when(trial.finishedAt ?? trial.startedAt)}</p>
    {trial.response && <p data-part="trial-response">{trial.response}</p>}
    {trial.usage ? <p>{t("roster.trial.usage", trial.usage)}</p> : trial.finishedAt !== undefined && <p>{t("roster.trial.noUsage")}</p>}
    {trial.threadId && useThread && <TrialThread t={t} id={trial.threadId} useThread={useThread} />}
  </div>;
}

function Warnings({ t, value }: { readonly t: RosterTranslator; readonly value: TrialWarnings | undefined }) {
  const names = value === undefined ? [] : [...value.skills, ...value.servers.map(serverName)];
  return names.length > 0 ? <p role="status">{t("roster.trial.unavailableHints", { names: names.join(", ") })}</p> : null;
}

function PreviewStatus({ t, form, checked, error }: {
  readonly t: RosterTranslator; readonly form: TrialForm | undefined; readonly checked: TrialCheck | undefined; readonly error?: string | undefined;
}) {
  if (error !== undefined) return <p role="alert">{refusalText(t, { ok: false, code: error })}</p>;
  if (form === undefined) return <p role="status">{t("roster.trial.noPair")}</p>;
  if (checked === undefined) return <p role="status">{t("roster.trial.validating")}</p>;
  if (!checked.ok) return <p role="alert">{refusalText(t, checked)}</p>;
  return <Warnings t={t} value={checked.warnings} />;
}

export function ProfileTrial({ t, port, input }: { readonly t: RosterTranslator; readonly port: RosterPort; readonly input: TrialPreview }) {
  if (!port.trialOptions || !port.validateTrial || !port.startTrial || !port.trial || !input.roleId) return null;
  return <TrialPanel t={t} port={port} input={input} />;
}

function TrialButtons({ t, live, canStart, stopping, busy, retry, start, cancel }: {
  readonly t: RosterTranslator; readonly live: boolean; readonly canStart: boolean; readonly stopping: boolean; readonly busy: boolean;
  readonly retry?: (() => void) | undefined; readonly start: () => void; readonly cancel?: (() => void) | undefined;
}) {
  return <div data-part="buttons">
    {retry && <Action off={busy} onClick={retry}>{t("common.retry")}</Action>}
    <Action off={!canStart || busy || live} onClick={start}>{t("roster.trial.start")}</Action>
    {live && cancel && <Action off={busy || stopping} onClick={cancel}>{t("roster.trial.stop")}</Action>}
  </div>;
}

function startRequest(form: TrialForm | undefined, hash: string | undefined): TrialRequest | undefined {
  return form === undefined || hash === undefined ? undefined : { ...form, expectedHash: hash };
}

function resultLabel(trial: TrialStatus, form: TrialForm | undefined, check: TrialCheck | undefined) {
  if (working(trial)) return `roster.trial.${trial.state}` as const;
  if (check === undefined && form !== undefined) return "roster.trial.validating";
  if (check?.ok !== true || check.fingerprint !== trial.hash) return "roster.trial.changed";
  return `roster.trial.${trial.state}` as const;
}

function TrialPairLabel({ t, form, options }: { readonly t: RosterTranslator; readonly form: TrialForm; readonly options?: TrialOptions | undefined }) {
  const name = options?.hostNames?.[form.hostId] || t("roster.trial.unnamedHost");
  return <p>{form.model.providerId} / {form.model.modelId} · {name}</p>;
}

function TrialPanel({ t, port, input }: { readonly t: RosterTranslator; readonly port: RosterPort; readonly input: TrialPreview }) {
  const options = useRead(() => port.trialOptions!(input.roleId, input.profile?.id), String(input.profile?.rev ?? ""), input.roleId);
  const form = formOf(input, options.data);
  const validation = useValidation(port, form, input.roleRevision);
  const command = useTrialCommand(port);
  const passed = validation.check?.ok === true ? validation.check : undefined;
  const id = command.id ?? passed?.trialId;
  const { data: trial, failed, load } = useTrialStatus(port, id);
  const request = startRequest(form, passed?.hash);
  const start = () => { if (request) void command.send(request); };
  const cancel = trialCancelAction(input.useRolePair && port.activeTrial !== undefined, id, command.send, load);
  return <section data-part="role-trial">
    <p data-part="note">{t("roster.trial.notice")} {t("roster.trial.rules")}</p>
    <details><summary>{t("roster.trial.exercise")}</summary><p>{TRIAL_EXERCISE}</p></details>
    {form && <TrialPairLabel t={t} form={form} options={options.data} />}
    <PreviewStatus t={t} form={form} checked={validation.check} error={command.error} />
    {failed && <p role="alert">{t("roster.trial.unread")}</p>}
    {trial && <TrialResult t={t} trial={trial} label={resultLabel(trial, form, validation.check)} />}
    <TrialButtons t={t} busy={command.busy} live={id !== undefined && working(trial)} stopping={trial?.state === "stopping"}
      canStart={request !== undefined} retry={validation.check?.ok === false ? validation.reload : undefined}
      start={start} cancel={cancel} />
  </section>;
}

function trialCancelAction(inList: boolean | undefined, id: string | undefined, send: (input: TrialRequest) => Promise<void>, load: () => void) {
  if (inList || id === undefined) return undefined;
  return () => { void send({ cancelTrialId: id }).then(load); };
}

export function ActiveRoleTrial({ t, port, roles }: { readonly t: RosterTranslator; readonly port: RosterPort; readonly roles?: readonly RoleView[] | null | undefined }) {
  const read = useRead(port.activeTrial, "");
  const command = useTrialCommand(port);
  useEffect(() => {
    if (!port.activeTrial) return;
    const timer = setInterval(read.load, 1_000);
    return () => clearInterval(timer);
  }, [port, read.load]);
  const trial = read.data;
  if (!trial || !port.startTrial) return null;
  const name = roles?.find(({ roleId }) => roleId === trial.roleId)?.name;
  return <section data-part="active-role-trial">
    {name && <strong>{name}</strong>}
    <p role="status">{t(`roster.trial.${trial.state}`)}</p>
    {command.error && <p role="alert">{refusalText(t, { ok: false, code: command.error })}</p>}
    <Action off={command.busy || trial.state === "stopping"} onClick={() => { void command.send({ cancelTrialId: trial.id }).then(read.load); }}>
      {t("roster.trial.stop")}
    </Action>
  </section>;
}
