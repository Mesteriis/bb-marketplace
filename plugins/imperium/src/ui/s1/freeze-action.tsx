// Заморозка и её снятие: одна подтверждаемая команда на указанную область.
import { useRef, useState } from "react";
import { DialogFrame } from "../board/dialog.tsx";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { LaunchFreeze, SafetyPort, ThawScope } from "../ports.ts";
import type { SafetyCommands, SafetyState } from "./safety-commands.ts";
import { SafetyReport } from "./safety-report.tsx";
import type { S1Translator } from "./text.ts";

type Choice = { readonly kind: "freeze"; readonly campaign: string } | { readonly kind: "thaw"; readonly scope: ThawScope };

function choiceOf(entry: LaunchFreeze): Choice | undefined {
  if ("scope" in entry) return { kind: "thaw", scope: entry.scope };
  if (entry.inherited) return undefined;
  return entry.frozen ? { kind: "thaw", scope: { campaign: entry.campaignId } } : { kind: "freeze", campaign: entry.campaignId };
}

function slotOf(choice: Choice): string {
  return choice.kind === "freeze" ? `freeze:${choice.campaign}` : `thaw:${JSON.stringify(choice.scope)}`;
}

export function FreezeActions({ t, port, commands, settled, campaigns }: {
  readonly t: S1Translator;
  readonly port: SafetyPort;
  readonly commands: SafetyCommands;
  readonly settled: SafetyState;
  readonly campaigns: readonly LaunchFreeze[];
}) {
  const [asked, setAsked] = useState<{ choice: Choice; title: string } | null>(null);
  const unasked = useConfirmFree();
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setAsked(null);
    opener.current?.focus();
  };
  const button = (entry: LaunchFreeze) => {
    const choice = choiceOf(entry);
    if (choice === undefined) return null;
    const slot = slotOf(choice);
    const off = settled.outcomes.get(slot)?.kind === "sending";
    const thaw = choice.kind === "thaw";
    const title = thaw ? t("node" in choice.scope ? "s1.thaw.node" : "project" in choice.scope ? "s1.thaw.project" : "s1.thaw.campaign",
      { title: entry.title }) : entry.title;
    return (
      <span key={slot} data-part={thaw ? "thaw" : "freeze"}>
        {thaw ? <span>{title} </span> : null}
        <button type="button" aria-disabled={off} title={title}
          onClick={(event) => {
            if (off) return;
            opener.current = event.currentTarget;
            setAsked({ choice, title });
          }}>
          {t(thaw ? "s1.thaw.button" : "s1.freeze.button")}
        </button>
        <SafetyReport t={t} outcome={settled.outcomes.get(slot)} />
      </span>
    );
  };
  const commit = (choice: Choice) => {
    const slot = slotOf(choice);
    if (choice.kind === "thaw") commands.send(slot, choice.scope, (id) => port.thaw(choice.scope, id));
    else commands.send(slot, choice.campaign, (id) => port.freeze(choice.campaign, id));
    close();
  };
  const thaw = asked?.choice.kind === "thaw";
  return (
    <>
      {campaigns.filter((entry) => entry.frozen).map(button)}
      {campaigns.filter((entry) => !entry.frozen).map(button)}
      {asked === null ? null : (
        <DialogFrame title={t(thaw ? "s1.thaw.title" : "s1.freeze.title")} onClose={close}>
          <p>{t(thaw ? "s1.thaw.text" : "s1.freeze.text", { title: asked.title })}</p>
          <div data-part="actions">
            <button type="button" data-part="cancel" onClick={close}>{t("common.cancel")}</button>
            <button type="button" onClick={() => commit(asked.choice)}>
              {t(unasked ? "s1.confirm" : thaw ? "s1.thaw.button" : "s1.freeze.confirm")}
            </button>
          </div>
        </DialogFrame>
      )}
    </>
  );
}
