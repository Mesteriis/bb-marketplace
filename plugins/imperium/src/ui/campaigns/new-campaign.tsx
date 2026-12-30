// Монтаж формы P5-09 (T1519, п. 2): кнопка над доской, выбор проекта и форма. Кампанию можно создать только в проекте с
// действующей привязкой на своём узле, поэтому предлагаются они.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ru } from "../i18n/ru.ts";
import { createTranslator } from "../i18n/translator.ts";
import type { ProjectsPort, ProjectsSnapshot } from "../ports.ts";
import { projectLabels } from "../projects/binding-dialog.tsx";
import { projectsT, serverName } from "../projects/server-badge.tsx";
import { leaveField } from "../shell/escape.tsx";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { CampaignForm, type CampaignFormPort } from "./campaign-form.tsx";

const t = createTranslator(ru, { strict: false });

const STYLE = `
[data-part="campaign"] { margin: 0; padding: 4px 12px 0; font-size: 13px; }
[data-part="campaign"] button, [data-part="campaign"] select, [data-part="campaign"] input, [data-part="campaign"] textarea { font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 3px 8px; max-width: 100%; box-sizing: border-box; }
[data-part="campaign"] button { min-height: 28px; cursor: pointer; }
[data-part="campaign"] button:disabled { opacity: 0.5; cursor: default; }
[data-part="campaign"] [data-part="panel"] { padding: 8px; border: 1px solid var(--border); border-radius: 6px; max-width: 640px; }
[data-part="campaign"] form, [data-part="campaign"] label { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
[data-part="campaign"] form { gap: 8px; margin-top: 8px; }
[data-part="campaign"] textarea { min-height: 48px; resize: vertical; }
[data-part="campaign"] p { margin: 0; overflow-wrap: anywhere; }
[data-part="campaign"] :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
`;

interface Choice {
  readonly id: string;
  readonly name: string;
}

/** Projects bound here, told apart where several share a name. */
function boundHere({ nodes, projects }: ProjectsSnapshot): Choice[] {
  const own = nodes.find((node) => node.local)?.nodeId;
  const nodeName = (nodeId: string) => {
    const node = nodes.find((one) => one.nodeId === nodeId);
    return node === undefined ? nodeId : serverName(projectsT, node);
  };
  const labels = projectLabels(projects, nodeName);
  return projects.flatMap((p, at) =>
    p.bindings.some((b) => b.state === "active" && b.nodeId === own) ? [{ id: p.projectId, name: labels[at]! }] : []);
}

/** Read on mount and with every new revision; a failed read keeps what was known. */
function useChoices(port: ProjectsPort, store: UiStore): readonly Choice[] {
  const revision = useUiValue(store, (s) => s.revision);
  const [choices, setChoices] = useState<readonly Choice[]>([]);
  useEffect(() => {
    let current = true;
    port.list().then((data) => { if (current) setChoices(boundHere(data)); }, () => undefined);
    return () => { current = false; };
  }, [port, revision]);
  return choices;
}

/** The opener is gone while the form is open: the focus goes back to it once it is drawn again. */
function useOpenerFocus(open: boolean) {
  const opener = useRef<HTMLButtonElement>(null);
  const wanted = useRef(false);
  useEffect(() => {
    if (open || !wanted.current) return;
    wanted.current = false;
    opener.current?.focus();
  }, [open]);
  return { opener, giveBack: () => void (wanted.current = true) };
}

function Panel({ choices, initial, port, onClose }: {
  readonly choices: readonly Choice[];
  readonly initial: string | null;
  readonly port: CampaignFormPort;
  readonly onClose: () => void;
}) {
  // The choice is made once, at opening, and never moves by itself, also when the list no longer has it (D1057).
  const [picked, setPicked] = useState<Choice>(() => choices.find((choice) => choice.id === initial) ?? choices[0]!);
  const select = useRef<HTMLSelectElement>(null);
  useEffect(() => select.current?.focus(), []);
  const listed = choices.some((choice) => choice.id === picked.id) ? choices : [picked, ...choices];
  const onKeyDown = (event: KeyboardEvent) => {
    if (leaveField(event) || event.key !== "Escape") return;
    event.preventDefault();
    onClose();
  };
  return (
    <div data-part="panel" onKeyDown={onKeyDown}>
      <label>
        {t("campaigns.form.project")}
        <select ref={select} name="campaign_project" value={picked.id} onChange={(event) => setPicked(listed.find((choice) => choice.id === event.target.value)!)}>
          {listed.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
        </select>
      </label>
      {/* Not keyed by the project: what is typed stays when another one is chosen. */}
      <CampaignForm projectId={picked.id} port={port} />
      <button type="button" onClick={onClose}>{t("common.close")}</button>
    </div>
  );
}

export function NewCampaign({ store, projects, port, projectId }: { readonly projectId?: string; readonly store: UiStore; readonly projects: ProjectsPort; readonly port: CampaignFormPort }) {
  const choices = useChoices(projects, store);
  const selected = useUiValue(store, (s) => s.view.projectId);
  const [open, setOpen] = useState(false);
  const { opener, giveBack } = useOpenerFocus(open);
  if (choices.length === 0 && !open) return null;
  const close = () => {
    giveBack();
    setOpen(false);
  };
  return (
    <div data-part="campaign">
      <style>{STYLE}</style>
      {/* One button of this name at a time: the form submits under the same words (s1-live-run, step 9). */}
      {open ? <Panel choices={choices} initial={projectId ?? selected} port={port} onClose={close} />
        : <button ref={opener} type="button" onClick={() => setOpen(true)}>{t("campaigns.form.submit")}</button>}
    </div>
  );
}
