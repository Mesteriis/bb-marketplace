// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { Gantt } from "../../src/ui/pipeline/gantt.tsx";
import type { Card, Run } from "../../src/ui/pipeline/port.ts";

const start = new Date(2026, 11, 1, 23, 55).getTime();
const end = new Date(2026, 11, 11, 12, 30).getTime();
const cards = [
  { cardId: "a", no: 1, title: "Код", state: "work", startedAt: start, endedAt: null, after: [], blocks: ["b"],
    steps: [{kind:"review", state:"running", text:null, round:2, startedAt:start, endedAt:null}] },
  { cardId: "b", no: 2, title: "Тест", state: "new", startedAt: null, endedAt: null, after: ["a"], blocks: [], steps: [] },
  { cardId: "c", no: 3, title: "Итог", state: "accepted", startedAt: null, endedAt: end, after: [], blocks: [], steps: [] },
].map(c => ({...c, createdAt:start, rev:1, what:"",kind:"work",stageKey:"dev",label:null,round:2,returns:{used:1,limit:2},holder:null,waiting:null,heldBy:null,waitingForSlot:false})) as Card[];

async function mount(stopped: boolean) {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const run = {state: stopped ? "stopped" : "running", startedAt:start, endedAt: stopped ? end : null} as Run;
  const draw = async (rows: Card[]) => act(async () => root.render(
    <Gantt cards={rows} run={run} now={end} open={() => {}} />,
  ));
  await draw(stopped ? cards : cards.slice(0,2));
  const row = (n: number) => host.querySelectorAll<HTMLButtonElement>(".ig-row")[n];
  return {host, row, draw, async close() { await act(async () => root.unmount()); host.remove(); }};
}

it("ends stopped work and steps at the stop time without queuing unstarted cards", async () => {
  const {host,row,close} = await mount(true);
  try {
    expect(row(0).getAttribute("aria-label")).toContain("01.12 23:55 – 11.12 12:30");
    expect(row(0).getAttribute("aria-label")).toContain("Ревью");
    expect(row(0).querySelector(".ig-bar b")?.textContent).toBe("Остановлена");
    expect(row(0).getAttribute("aria-label")).toContain("№2");
    expect(row(0).querySelector("i")?.title).not.toContain("Сейчас");
    expect(row(1).getAttribute("aria-label")).toContain("Не запускалась");
    expect(host.querySelector("[data-future=true]")).toBeNull();
    await act(async () => Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Показать принятые")!.click());
    expect(row(2).querySelector(".ig-bar")?.getAttribute("title")).toBe("11.12 12:30");
    expect(row(2).querySelector("[data-future=true]")).toBeNull();
    const stamps = Array.from(host.querySelectorAll(".ig-axis span"), el => el.textContent);
    expect(stamps.length).toBeGreaterThan(1);
    expect(stamps[0]).toBe("01.12 00:00");
    expect(new Set(stamps).size).toBe(stamps.length);
  } finally { await close(); }
});

it("uses the server clock, announces waits and retains keyboard focus after acceptance", async () => {
  const {host,row,draw,close} = await mount(false);
  try {
    expect(host.querySelector(".ig-axis strong")?.textContent).toBe("11.12 12:30");
    expect(row(1).getAttribute("aria-label")).toContain("Ждёт зависимостей");
    await act(async () => row(0).focus());
    const focused = document.activeElement;
    await draw([{...cards[0],state:"accepted",endedAt:end,blocks:[]},{...cards[1],after:[]}]);
    expect(document.activeElement).toBe(focused);
  } finally { await close(); }
});

it("keeps facts inside the time axis if the server clock moves backwards", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Gantt cards={[{...cards[0],endedAt:end},{...cards[1],state:"work",startedAt:end}]} run={{state:"running",startedAt:start} as Run}
      now={start + 60000} open={() => {}} />));
    expect(host.querySelector(".ig-axis strong")?.textContent).toBe("11.12 12:30");
    const bars = host.querySelectorAll<HTMLElement>(".ig-bar");
    expect(parseFloat(bars[1].style.left) + parseFloat(bars[1].style.width)).toBe(784);
  } finally { await act(async () => root.unmount()); }
});
