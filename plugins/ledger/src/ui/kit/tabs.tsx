import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import "./tabs.css";

export interface TabItem {
  id: string;
  label: string;
  /** Shown as a small counter after the label, e.g. meetings waiting for action. */
  count?: number;
}

/** Tabs with arrow-key movement; only the active panel is rendered. */
export function Tabs({ label, tabs, active, onChange, children }: {
  label: string;
  tabs: readonly TabItem[];
  active: string;
  onChange(id: string): void;
  children: ReactNode;
}) {
  const prefix = useId();
  const list = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = (tabs.findIndex(tab => tab.id === active) + step + tabs.length) % tabs.length;
    onChange(tabs[index].id);
    list.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[index]?.focus();
  }
  return <div className="ledger-tabs">
    <div ref={list} className="ledger-tab-list" role="tablist" aria-label={label} onKeyDown={move}>
      {tabs.map(tab => <button key={tab.id} type="button" role="tab" id={`${prefix}-${tab.id}`}
        aria-selected={tab.id === active} aria-controls={`${prefix}-panel`} tabIndex={tab.id === active ? 0 : -1}
        onClick={() => onChange(tab.id)}>
        {tab.label}{tab.count ? <span className="ledger-tab-count" aria-label={`, ждут: ${tab.count}`}>{tab.count}</span> : null}
      </button>)}
    </div>
    <div id={`${prefix}-panel`} className="ledger-tab-panel" role="tabpanel" aria-labelledby={`${prefix}-${active}`}>{children}</div>
  </div>;
}
