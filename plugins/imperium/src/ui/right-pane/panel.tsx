// Три вкладки средствами самой оболочки — запасной режим, когда у BB нет правых вкладок (Q-22).
import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { StepPort } from "../ports.ts";
import type { UiStore } from "../state/view-state.ts";
import { AttentionTab } from "./attention-tab.tsx";
import { EventsTab } from "./events-tab.tsx";
import type { RightPanePort, UseExecutorThread } from "./ports.ts";
import { rightT, type RightTranslator } from "./tab-frame.tsx";
import { TaskTab } from "./task-tab.tsx";

const TABS = [
  { id: "task", Tab: TaskTab },
  { id: "attention", Tab: AttentionTab },
  { id: "events", Tab: EventsTab },
] as const;

const AT = "[data-imperium-tabs]";
const STYLE = `
${AT} [role="tablist"] { display: flex; flex-wrap: wrap; gap: 0 2px; padding: 0 8px; border-bottom: 1px solid var(--border); }
${AT} [role="tab"] { min-height: 32px; padding: 4px 6px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--muted-foreground); font: inherit; font-size: 12px; cursor: pointer; }
${AT} [role="tab"][aria-selected="true"] { border-bottom-color: var(--primary); color: var(--foreground); font-weight: 650; }
`;

/** Where an arrow, Home or End goes from `at`; undefined: not a tab key. */
function moved(key: string, at: number): number | undefined {
  if (key === "Home") return 0;
  if (key === "End") return TABS.length - 1;
  const step = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  return step === 0 ? undefined : (at + step + TABS.length) % TABS.length;
}

export function RightTabs({ store, port, steps, useThread, t = rightT }: {
  readonly store: UiStore;
  readonly port?: RightPanePort | undefined;
  readonly steps?: StepPort | undefined;
  readonly useThread?: UseExecutorThread | undefined;
  readonly t?: RightTranslator;
}) {
  const [at, setAt] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const base = useId();
  const { id, Tab } = TABS[at]!;
  const onKeyDown = (event: KeyboardEvent) => {
    const next = moved(event.key, at);
    if (next === undefined) return;
    event.preventDefault();
    setAt(next);
    tabs.current[next]?.focus();
  };
  return (
    <div data-imperium-tabs>
      <style>{STYLE}</style>
      <div role="tablist" aria-label={t("right.tabs")} onKeyDown={onKeyDown}>
        {TABS.map((tab, index) => (
          <button key={tab.id} ref={(el) => { tabs.current[index] = el; }} type="button" role="tab" id={`${base}-${tab.id}`} aria-selected={index === at} tabIndex={index === at ? 0 : -1} onClick={() => setAt(index)}>
            {t(`right.tab.${tab.id}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-labelledby={`${base}-${id}`}>
        <Tab store={store} port={port} steps={steps} useThread={useThread} t={t} />
      </div>
    </div>
  );
}
