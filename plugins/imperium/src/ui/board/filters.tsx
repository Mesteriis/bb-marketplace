// Search, grouping and the filters of the board (card P4-04; screens.md §3.1, §3.4). The filters are written to the
// view through `setFilter`; the search text stays in the store outside the view (D335).
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { PHASES } from "../../core/i18n/index.ts";
import type { BoardSnapshot, BoardTask, ServerNode } from "../ports.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import type { BoardTranslator } from "./card.tsx";
import { activeFilters, FILTER_KEYS, valueOf, valuesOf, type FilterKey, type Filters } from "./filter-match.ts";
import { GROUPINGS, type Grouping } from "./lanes.ts";

interface Option {
  readonly value: string;
  readonly label: string;
}

type Options = Readonly<Record<FilterKey, readonly Option[]>>;

const yesNo = (t: BoardTranslator): Option[] => [{ value: "yes", label: t("board.filter.yes") }, { value: "no", label: t("board.filter.no") }];

export function serverLabel(t: BoardTranslator, node: ServerNode | undefined, nodeId: string): string {
  if (node === undefined) return nodeId;
  return node.local || node.name === null ? t("board.server.local") : node.name;
}

/** One option per value the tasks offer under a key, by label. */
function offered(tasks: readonly BoardTask[], key: FilterKey, label: (task: BoardTask, value: string) => string): Option[] {
  const found = new Map<string, string>();
  for (const task of tasks) {
    const value = valueOf(task, key);
    if (value !== null) found.set(value, label(task, value));
  }
  return [...found].map(([value, text]) => ({ value, label: text })).sort((a, b) => a.label.localeCompare(b.label, "ru"));
}

function optionsOf(t: BoardTranslator, { nodes, tasks }: BoardSnapshot): Options {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  return {
    campaign: offered(tasks, "campaign", (task) => task.campaign.title),
    agent: offered(tasks, "agent", (task) => task.assignee!.name || t("board.unknown")),
    phase: PHASES.map((phase) => ({ value: phase, label: t(`status.phase.${phase}`) })),
    server: offered(tasks, "server", (_task, nodeId) => serverLabel(t, byId.get(nodeId), nodeId)),
    host: offered(tasks, "host", (_task, hostId) => hostId),
    blocked: yesNo(t),
    decision: yesNo(t),
  };
}

/** A value outside the offered ones keeps its machine form. */
const labelIn = (options: readonly Option[], value: string): string => options.find((option) => option.value === value)?.label ?? value;

function Group({ t, name, options, chosen, set }: {
  readonly t: BoardTranslator;
  readonly name: FilterKey;
  readonly options: readonly Option[];
  readonly chosen: readonly string[];
  readonly set: (values: readonly string[]) => boolean;
}) {
  const [refused, setRefused] = useState(false);
  const toggle = (value: string) => setRefused(!set(chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value]));
  return (
    <fieldset data-filter-group={name}>
      <legend>{t(`board.filter.${name}`)}</legend>
      {options.map(({ value, label }) => (
        <label key={value}>
          <input type="checkbox" data-filter={name} value={value} checked={chosen.includes(value)} onChange={() => toggle(value)} />
          {label}
        </label>
      ))}
      {refused ? <p role="alert">{t("board.filter.refused")}</p> : null}
    </fieldset>
  );
}

/**
 * A removed chip takes its button with it: the focus goes to the chip that takes the place, else to the search field.
 */
function useChipFocus(fallback: RefObject<HTMLInputElement | null>) {
  const root = useRef<HTMLDivElement>(null);
  const wanted = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (wanted.current === null) return;
    const next = root.current?.querySelectorAll<HTMLElement>('[data-part="chip"]')[wanted.current];
    (next ?? fallback.current)?.focus();
    wanted.current = null;
  });
  /** `at` is the place of the removed chip; -1: all of them go. */
  return { root, removing: (at: number) => { wanted.current = at; } };
}

/** The restricting values as buttons that remove them, and the reset of all of them. */
function Chips({ t, store, filters, options, fallback }: {
  readonly t: BoardTranslator;
  readonly store: UiStore;
  readonly filters: Filters;
  readonly options: Options;
  readonly fallback: RefObject<HTMLInputElement | null>;
}) {
  const focus = useChipFocus(fallback);
  const active = activeFilters(filters);
  if (active.length === 0) return null;
  const chips = active.flatMap(([key, values]) => values.map((value) => ({ key, value, values })));
  const reset = () => {
    focus.removing(-1);
    active.forEach(([key]) => store.setFilter(key, []));
  };
  return (
    <div ref={focus.root} data-part="chips" role="group" aria-label={t("board.filters.active")}>
      {chips.map(({ key, value, values }, at) => {
        const chip = { name: t(`board.filter.${key}`), value: labelIn(options[key], value) };
        const remove = () => {
          focus.removing(at);
          store.setFilter(key, values.filter((v) => v !== value));
        };
        return (
          <button type="button" key={`${key}:${value}`} data-part="chip" title={t("board.filter.remove", chip)} aria-label={t("board.filter.remove", chip)} onClick={remove}>
            {t("board.filter.chip", chip)}
          </button>
        );
      })}
      <button type="button" onClick={reset}>{t("board.filters.reset")}</button>
    </div>
  );
}

export function Filters({ t, store, data, grouping, onGrouping, refresh }: {
  readonly refresh?: ReactNode;
  readonly t: BoardTranslator;
  readonly store: UiStore;
  readonly data: BoardSnapshot;
  readonly grouping: Grouping;
  readonly onGrouping: (grouping: Grouping) => void;
}) {
  const filters = useUiValue(store, (s) => s.view.filters);
  const search = useUiValue(store, (s) => s.search);
  const options = optionsOf(t, data);
  const phases = valuesOf(filters, "phase");
  const archive = phases.length === 1 && phases[0] === "archived";
  const field = useRef<HTMLInputElement>(null);
  return (
    <div data-part="filters">
      <div data-part="bar">
        <button type="button" aria-pressed={archive} onClick={() => store.setFilter("phase", archive ? [] : ["archived"])}>
          {t("board.section.archive")}
        </button>
        <input ref={field} type="search" value={search} placeholder={t("board.search")} aria-label={t("board.search")} onChange={(event) => store.setSearch(event.target.value)} />
        {refresh}
      </div>
      <details>
        <summary>{t("board.filters")}</summary>
        <label>
          {t("board.group.label")}
          <select data-part="grouping" value={grouping} onChange={(event) => onGrouping(event.target.value as Grouping)}>
            {GROUPINGS.map((value) => <option key={value} value={value}>{t(`board.group.${value}`)}</option>)}
          </select>
        </label>
        <div data-part="groups">
          {FILTER_KEYS.map((name) => (
            <Group key={name} t={t} name={name} options={options[name]} chosen={valuesOf(filters, name)} set={(values) => store.setFilter(name, values)} />
          ))}
        </div>
      </details>
      <Chips t={t} store={store} filters={filters} options={options} fallback={field} />
    </div>
  );
}
