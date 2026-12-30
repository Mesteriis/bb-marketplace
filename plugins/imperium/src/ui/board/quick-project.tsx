import { useRef, useState } from "react";
import type { BoardTranslator } from "./card.tsx";

export const LAST = "imperium.quick.bbProject";
const HISTORY = "imperium.quick.recent";

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly projectId?: string;
}

function recent(): string[] {
  const last = window.localStorage.getItem(LAST);
  const raw = window.localStorage.getItem(HISTORY);
  let saved: unknown;
  try { saved = raw && JSON.parse(raw); } catch { saved = []; }
  return [...new Set([last, ...(Array.isArray(saved) ? saved : [])].filter((id): id is string => typeof id === "string" && !!id))].slice(0, 5);
}

export function rememberProject(id: string) {
  const ids = [id, ...recent().filter(other => other !== id)].slice(0, 5);
  window.localStorage.setItem(LAST, id);
  window.localStorage.setItem(HISTORY, JSON.stringify(ids));
}

export function rankedProjects(projects: readonly Project[]) {
  const ids = recent();
  const names = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
  const rank = (one: Project) => {
    const index = ids.indexOf(one.id);
    return index >= 0 ? index : ids.length + (one.projectId ? 0 : 1);
  };
  return projects.map(one => ({ ...one, recent: ids.includes(one.id) }))
    .sort((a, b) => rank(a) - rank(b) || names.compare(a.name, b.name));
}

export function QuickProject({ t, projects, value, locked, choose }: {
  t: BoardTranslator;
  projects: ReturnType<typeof rankedProjects>;
  value: string;
  locked: boolean;
  choose: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLSelectElement>(null);
  const search = locked ? "" : query.trim().toLowerCase();
  const matches = projects.filter(one => one.name.toLowerCase().includes(search));
  const select = (id: string) => {
    choose(id);
    setQuery("");
  };
  const groups = [
    [t("board.quick.recent"), matches.filter(one => one.recent)],
    [t("board.quick.bound"), matches.filter(one => !one.recent && one.projectId)],
    [t("board.quick.other"), matches.filter(one => !one.recent && !one.projectId)],
  ] as const;
  const shownRows = matches.length + groups.filter(([, items]) => items.length > 0).length + 1;
  return <div data-part="field">
    <span>{t("board.quick.project")}</span>
    {!locked && projects.length > 1 && <input type="search" aria-label={t("board.quick.search")} placeholder={t("board.quick.search")}
      value={query} onChange={event => {
        setQuery(event.target.value);
        choose("");
      }} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown" || event.key === "Enter") {
          event.preventDefault();
          if (event.key === "Enter" && search && matches.length === 1) select(matches[0]!.id);
          list.current?.focus();
        }
      }} />}
    <select ref={list} name="project" aria-label={t("board.quick.project")} value={value} disabled={locked}
      size={search ? Math.min(6, shownRows) : 1} style={search ? { height: "auto" } : undefined}
      onChange={event => select(event.target.value)}>
      <option value="">{t(search && !matches.length ? "board.quick.noMatch" : "board.quick.pick")}</option>
      {groups.map(([label, items]) => items.length ? <optgroup key={label} label={label}>
        {items.map(one => <option key={one.id} value={one.id}>{one.label}</option>)}
      </optgroup> : null)}
    </select>
  </div>;
}
