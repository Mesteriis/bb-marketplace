import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { PipelinePort } from "./port.ts";

type StageDraft = { dialog: "return" | "repeat"; rev: number; stage: string; note: string };
export type Place = {
  lane?: number;
  idea?: {text: string; project: string; pipe: string};
  filter?: string;
  gantt?: boolean;
  requirement?: string;
  chosen?: string;
  selected?: string;
  related?: boolean;
  past?: boolean;
  answer?: string;
  stage?: StageDraft;
  question?: StageDraft;
  requirementChoice?: {
    readonly stamp: string;
    readonly picked: Readonly<Record<number, string>>;
    readonly labels: readonly string[];
  };
  newProject?: { title: string; text: string; pipeline: string };
  creation?: { selected: string; text: string; choice?: string };
  scroll?: Record<string, [number, number]>;
};

// BB монтирует панель заново при разделении окна. Порт живёт весь сеанс плагина.
// Храним только открытое место каждого проекта, без записи черновиков на диск.
type Location = { prompts: Map<string,string>; id?: string; place: Place; projectPlace?: Place; globalRunId?: string };
const locations = new WeakMap<PipelinePort, Map<string | null, Location>>();
export function locationFor(port: PipelinePort, project: string | null, groupId?: string) {
  let projects = locations.get(port);
  if (!projects) locations.set(port, projects = new Map());
  const key = groupId !== undefined ? "group:" + groupId : project === null ? null : "project:" + project;
  let location = projects.get(key);
  if (!location) projects.set(key, location = { place: {}, prompts: new Map() });
  return location;
}

export const CurrentPlace = createContext<Place | undefined>(undefined);
export function usePlace<K extends keyof Place>(key: K, initial: Place[K]) {
  const place = useContext(CurrentPlace);
  const state = useState<Place[K]>(() => place?.[key] ?? initial);
  const [value] = state;
  useLayoutEffect(() => {
    if (place) place[key] = value;
  }, [place, key, value]);
  return state;
}

export function useRunScroll(gantt: boolean) {
  const place = useContext(CurrentPlace);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = bar.current?.closest<HTMLElement>(".ip");
    if (!place || !root) return;
    const offsets = place.scroll ??= {};
    const areas = new Map<HTMLElement, string>([[root, gantt ? "chart" : "board"]]);
    root.querySelectorAll<HTMLElement>(".ip-stages,.ip-columns,.ip-scroll,.ig").forEach((el, i) =>
      areas.set(el, (gantt ? "chart" : "board") + i));
    for (const [el, key] of areas) {
      const offset = offsets[key];
      if (!offset) continue;
      [el.scrollLeft, el.scrollTop] = offset;
      if (el.classList.contains("ig")) el.style.setProperty("--ig-offset", el.scrollLeft + "px");
    }
    const save = (event: Event) => {
      const el = event.target as HTMLElement;
      const key = areas.get(el);
      if (key) offsets[key] = [el.scrollLeft, el.scrollTop];
    };
    root.addEventListener("scroll", save, true);
    return () => root.removeEventListener("scroll", save, true);
  }, [place, gantt]);
  return bar;
}
