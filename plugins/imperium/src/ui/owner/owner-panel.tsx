// P4-01c, T1558: то о владельце, что касается всей панели: сообщение, вопрос перед командой и ожидание окна Mac. Пусто — в
// дереве ничего нет.
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { boardT as b } from "../board/card.tsx";
import { acceptance } from "../i18n/ru/pipeline.ts";
import { AcceptTask, AcceptWindow } from "./accept-window.tsx";
import { Countdown } from "./countdown.tsx";
import { t } from "../i18n/translator.ts";
import type { PresenceReason } from "../ports.ts";
import type { Asked, DeskState, OwnerDesk, OwnerNotice, Question, Retry } from "./desk.ts";
import type { OwnerStatus } from "./use-owner-status.ts";

const ROOT = '[data-part="owner"]';
const STYLE = `
${ROOT} { padding: 0 12px; font-size: 13px; color: var(--foreground); }
${ROOT} [data-testid="owner-notice"] { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 6px 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--muted); overflow-wrap: anywhere; }
${ROOT} [data-testid="owner-notice"] p { margin: 0; flex: 1 1 200px; }
${ROOT} button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; min-height: 28px; padding: 3px 12px; cursor: pointer; }
${ROOT} [role="dialog"] p { margin: 0 0 8px; overflow-wrap: anywhere; }
${ROOT} [role="dialog"] label { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
${ROOT} [role="dialog"] input { font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 6px 8px; width: 100%; box-sizing: border-box; }
${ROOT} [data-part="actions"] { display: flex; gap: 8px; }
${ROOT} :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
`;

const REFUSED = {
  transport_not_allowed: "owner.reason.transport_not_allowed",
  unconfigured: "owner.reason.unconfigured",
  no_active_credential: "owner.reason.no_active_credential",
  storage_unavailable: "owner.reason.storage_unavailable",
  owner_locked: "owner.reason.owner_locked",
  kdf_params_weak: "owner.refused.kdf_params_weak",
  context_incomplete: "owner.refused.context_incomplete",
  unreachable: "owner.refused.unreachable",
} as const satisfies Record<Extract<OwnerNotice, { kind: "refused" }>["code"], string>;

const PRESENCE = {
  not_mac: "owner.presence.not_mac",
  no_device: "owner.presence.no_device",
  no_program: "owner.presence.no_program",
  failed: "owner.presence.failed",
} as const satisfies Record<PresenceReason, string>;

function noticeText(notice: OwnerNotice): string | null {
  if (notice.kind === "stale") return t("owner.stale.unasked");
  if (notice.kind === "refused") return t(REFUSED[notice.code]);
  if (notice.kind === "busy") return t("owner.busy", { asking: notice.asking });
  return notice.kind === "presence" ? t(PRESENCE[notice.reason ?? "failed"]) : null;
}

function Notice({ text, action, onAction, alert }: { readonly text: string; readonly action: string; readonly onAction: () => void; readonly alert: boolean }) {
  return (
    <div data-testid="owner-notice" role={alert ? "alert" : "status"}>
      <p>{text}</p>
      <button type="button" onClick={onAction}>{action}</button>
    </div>
  );
}

const isRun = ({ command }: Asked): boolean => command.name === "pipeline.run.accept" || command.name === "pipeline.run.choose";

/** Слова окна о том, что принимают: задачу или итог заявки. */
function wording(about: Asked) {
  if (!isRun(about)) {
    return { ask: b("board.confirm.ask"), remaining: b("board.confirm.remaining"), locked: b("board.confirm.locked"), unread: b("board.confirm.unread") };
  }
  if (about.command.name === "pipeline.run.choose") return { ...acceptance, ask: "Подтвердите способ работы над новым проектом" };
  const merge = (about.command.payload as { merge?: unknown } | null)?.merge === true;
  return { ...acceptance, ask: merge ? acceptance.merge : acceptance.keep };
}

function TaskName({ about }: { about: Asked }) {
  const id = isRun(about) ? about.command.scope.campaign : about.command.scope.task;
  if (!id || !about.nameOf) return null;
  const title = about.nameOf(id);
  const project = about.nameOf(id, "project");
  return title ? <AcceptTask title={title} project={project} /> : null;
}

/** Окно вопроса; после ответа фокус возвращается туда, откуда команду отправили. */
function QuestionWindow({ desk, asking, children }: { readonly desk: OwnerDesk; readonly asking: Question; readonly children: ReactNode }) {
  const [before] = useState(() => document.activeElement);
  useEffect(() => () => {
    if (before instanceof HTMLElement && before.isConnected) before.focus();
  }, [before]);
  return (
    <AcceptWindow title={asking.kind === "phrase" || asking.kind === "checking" ? wording(asking).ask : asking.retry?.reason === "owner_locked" ? b("board.confirm.pause") : t("owner.confirm.title")} onClose={() => desk.answer(asking.id, null)}>
      <TaskName about={asking} />
      {children}
    </AcceptWindow>
  );
}

/** Одно поле фразы. Поле неуправляемое: фраза живёт только в нём и стирается при отправке, отмене и закрытии окна. */
function PhraseForm({ wrong, onSubmit, onCancel }: { readonly wrong: boolean; readonly onSubmit: (phrase: string) => void; readonly onCancel: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = field.current!;
    input.focus();
    return () => {
      input.value = "";
    };
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const phrase = field.current!.value;
    field.current!.value = "";
    if (phrase.trim() !== "") onSubmit(phrase);
  };
  return (
    <form data-testid="owner-phrase" onSubmit={submit}>
      {wrong ? <p role="alert">{t("owner.phrase.wrong")}</p> : null}
      <label>
        {b("board.confirm.phrase")}
        <input ref={field} type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" />
      </label>
      <div data-part="actions">
        <button type="button" data-part="cancel" onClick={onCancel}>{t("common.cancel")}</button>
        <button type="submit">{b("board.confirm.accept")}</button>
      </div>
    </form>
  );
}

function Asking({ desk, asking }: { readonly desk: OwnerDesk; readonly asking: Question }) {
  if (asking.kind === "checking") return (
    <QuestionWindow desk={desk} asking={asking}>
      <p role="status">{b("board.confirm.checking")}</p>
      <div data-part="actions">
        <button type="button" data-part="cancel" onClick={() => desk.answer(asking.id, null)}>{t("common.close")}</button>
      </div>
    </QuestionWindow>
  );
  return (
    <QuestionWindow desk={desk} asking={asking}>
      {asking.retry ? <RetryPrompt asking={asking} desk={desk} retry={asking.retry} /> : asking.kind === "phrase"
        ? <PhraseForm wrong={asking.wrong} onSubmit={(phrase) => desk.answer(asking.id, phrase)} onCancel={() => desk.answer(asking.id, null)} />
        : (
          <div data-part="actions">
            <button type="button" data-part="cancel" onClick={() => desk.answer(asking.id, null)}>{t("common.cancel")}</button>
            <button type="button" onClick={() => desk.answer(asking.id, "")}>{t("owner.confirm.yes")}</button>
          </div>
        )}
    </QuestionWindow>
  );
}

function RetryPrompt({ desk, retry, asking }: { asking: Question; desk: OwnerDesk; retry: Retry }) {
  const repeat = () => desk.answer(asking.id, "");
  const locked = retry.reason === "owner_locked";
  const words = wording(asking);
  return <>
    {locked ? <>
      <p>{words.locked}</p>
      <Countdown until={retry.until} done={repeat} />
    </> : <>
      <p>{retry.reason === "unread" ? words.unread : retry.reason === "confirmation_busy" ? t("owner.busy", { asking: retry.asking })
        : retry.reason === "presence_failed" ? b("board.confirm.macFailed") : b("board.confirm.declined")}</p>
      <p>{words.remaining}</p>
    </>}
    <div data-part="actions">
      <button type="button" data-part="cancel" onClick={() => desk.answer(asking.id, null)}>{t("common.close")}</button>
      {!locked && <button type="button" data-primary onClick={repeat}>{b("board.confirm.retry")}</button>}
    </div>
  </>;
}

function Waiting({ desk, about }: { desk: OwnerDesk; about: Asked }) {
  return (
    <AcceptWindow title={t("owner.touchid.waiting")} onClose={desk.hideWaiting}>
      <TaskName about={about} />
      <p role="status">{b("board.confirm.closeHint")}</p>
      <div data-part="actions"><button type="button" data-part="cancel" onClick={desk.hideWaiting}>{t("common.close")}</button></div>
    </AcceptWindow>
  );
}

const speaks = (status: OwnerStatus["state"], { notice, asking, waiting }: DeskState): boolean =>
  status === "unavailable" || notice !== null || asking !== null || waiting !== null;

export interface OwnerPanelProps {
  readonly desk: OwnerDesk;
  readonly status: OwnerStatus;
}

export function OwnerPanel({ desk, status }: OwnerPanelProps) {
  const state = useSyncExternalStore(desk.subscribe, desk.state, desk.state);
  if (!speaks(status.state, state)) return null;
  const { asking, waiting, notice } = state;
  const said = notice === null ? null : noticeText(notice);
  return (
    <div data-part="owner">
      <style>{STYLE}</style>
      {status.state === "unavailable" ? <Notice alert text={t("owner.error.check_failed")} action={t("common.retry")} onAction={status.retry} /> : null}
      {said === null ? null : <Notice alert text={said} action={t("common.close")} onAction={() => desk.tell(null)} />}
      {asking === null ? null : <Asking key={asking.id} desk={desk} asking={asking} />}
      {waiting === null || asking !== null ? null : <Waiting desk={desk} about={waiting} />}
    </div>
  );
}
