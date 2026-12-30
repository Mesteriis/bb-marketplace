import type { ReactNode } from "react";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { appStore } from "./app-store.ts";
import { shellT, type ShellKey, type ShellTranslator } from "./i18n.ts";

const ROOT = '[data-part="imperium-header"]';
// BB's title bar (`page-header`) is three lines of text tall and gives the plugin no room to shrink: in a narrow one the
// indicators stand in a column and «Создать» keeps beside them; in the narrowest the text is smaller and «Создать» is
// «+» under its own name, so BB's own title and buttons stay whole (T1532).
const STYLE = `
${ROOT}:has(>button.ip-primary){font:13px system-ui;gap:8px;white-space:nowrap}
${ROOT}>button,${ROOT} input[type=search]{border:1px solid var(--border);border-radius:8px;background:var(--background);color:var(--foreground);font:inherit;padding:6px 10px}
${ROOT}>button{cursor:pointer}
${ROOT}>button:hover{background:var(--accent)}
${ROOT}>button.ip-primary{color:var(--primary-foreground);background:var(--primary);font-weight:600}
${ROOT} .if-search{display:flex;position:relative;align-items:center}
${ROOT} .if-search svg{position:absolute;left:8px;pointer-events:none;width:16px;height:16px}
${ROOT} input[type=search]{padding-left:29px;width:clamp(72px,14cqw,240px)}
@container page-header (max-width:740px){
  ${ROOT}:has(>button.ip-primary){gap:4px}
  ${ROOT}>button{font-size:0;padding:5px 7px}
  ${ROOT}>button:after{content:"☷";font-size:16px}
  ${ROOT}>button.ip-primary:after{content:"+";font-size:16px}
  ${ROOT} input[type=search]{width:34px;padding-right:2px}
  ${ROOT} input[type=search]:focus{width:24cqw}
}

${ROOT} { display: inline-flex; align-items: center; gap: 12px; font-size: 12px; color: var(--muted-foreground); }
${ROOT} > [data-part="indicators"] { display: contents; }
/* The longest notice does not fit beside the link state a little above the narrow bar either. */
@container page-header (max-width: 900px) {
  ${ROOT} [data-part="indicators"] > [data-short] { font-size: 0; }
  ${ROOT} [data-part="indicators"] > [data-short]::after { content: attr(data-short); content: attr(data-short) / ""; font-size: 12px; vertical-align: top; }
}
@container page-header (max-width: 775px) {
  ${ROOT} { gap: 8px; }
  ${ROOT} > [data-part="indicators"] { display: inline-flex; flex-direction: column; align-items: flex-end; line-height: 14px; white-space: nowrap; }
  ${ROOT} [data-part="create"] { flex-direction: column; gap: 0; position: static; }
  ${ROOT} [data-part="create"] [data-part="window"] { width: min(420px, 100%); }
}
@container page-header (max-width: 288px) {
  ${ROOT} { gap: 4px; }
  ${ROOT} > [data-part="indicators"] { font-size: 11px; }
  ${ROOT} [data-part="indicators"] > [data-short]::after { font-size: 11px; }
  ${ROOT} [data-part="create"] > button { min-width: 24px; padding: 0; font-size: 0; }
  ${ROOT} [data-part="create"] > button::after { content: "+"; content: "+" / ""; font-size: 16px; }
  ${ROOT} [data-part="create"] > [data-part="notice"] { font-size: 0; }
}
`;

const LINK_LABEL = { live: "shell.conn.live", stale: "shell.conn.stale", lost: "shell.conn.lost" } as const satisfies Record<string, ShellKey>;

export interface HeaderProps {
  readonly store?: UiStore;
  /** Controls of other cards, right of the indicator («Создать» — P4-05). */
  readonly actions?: ReactNode;
  readonly t?: ShellTranslator;
}

/** `navPanel.headerContent`: the link state, mounted by BB apart from the tab body. */
export function ImperiumHeader({ store = appStore, actions, t = shellT }: HeaderProps) {
  const connection = useUiValue(store, (s) => s.connection);
  const saveFailed = useUiValue(store, (s) => s.saveFailed);
  // Nothing is said of a link nobody observes (D1155): the indicator appears with the first real state.
  const label = connection === null ? null : t(LINK_LABEL[connection.state]);
  return (
    <span data-part="imperium-header">
      {/* Hoisted to the document head: the header's own text stays what it says. */}
      <style href="imperium-header" precedence="medium">{STYLE}</style>
      <span data-part="indicators">
        {saveFailed ? <span role="status" title={t("shell.view.unsaved")} data-short={t("shell.view.unsaved.short")}>{t("shell.view.unsaved")}</span> : null}
        {label === null ? null : <span data-testid="connection-indicator" role="status" aria-label={`${t("shell.conn.label")}: ${label}`}>{label}</span>}
      </span>
      {actions}
    </span>
  );
}
