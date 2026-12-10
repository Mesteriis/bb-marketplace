// Inbox, «Очередь»: the page as a tree — the groups with their counts, three figures, the rows and the meetings that wait.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { Inbox, type InboxMeetings } from "../../src/ui/inbox/index.ts";
import type { InboxSource } from "../../src/ui/inbox/model.ts";
import { elements } from "../ui-kit/tree.ts";

const ready = (value: number) => ({ status: "ready" as const, value });
const sources: InboxSource[] = [
  { id: "meetings", data: ready(2) }, { id: "zenmoney", data: ready(0) }, { id: "transfers", data: ready(1) }, { id: "periods", data: ready(0) },
  { id: "dry", data: ready(0) }, { id: "reviews", data: ready(0) }, { id: "deadlines", data: ready(0) }, { id: "radar", data: ready(3) },
];
const meetings: InboxMeetings = { count: 2, minutes: 75, written: 5, problems: [], rows: [
  { key: "a", day: "09.12.2026", title: "Sync", minutes: "45 мин", state: "Нужна проверка" },
  { key: "b", day: "10.12.2026", title: "Daily", minutes: "30 мин", state: "Готова" },
] };
const page = (patch: Partial<Parameters<typeof Inbox>[0]> = {}) => elements(h(Inbox, { sources, meetings: { status: "ready", value: meetings },
  group: "all", onGroup() {}, onOpen() {}, ...patch }));
const figures = (tree: ReturnType<typeof page>) => tree.filter(node => node.type === "article").map(node => node.props["aria-label"]);
const texts = (tree: ReturnType<typeof page>, className: string) => tree.filter(node => node.props.className === className).map(node => node.text);

test("the groups with their counts, the figures and the rows of everything that waits", () => {
  const tree = page();
  assert.deepEqual(tree.filter(node => node.props.role === "radio").map(node => [node.text, node.props["aria-checked"]]), [
    ["Все · 6", true], ["Встречи · 2", false], ["Банк · 1", false], ["Документы · 0", false], ["Налоги · 3", false],
  ]);
  assert.deepEqual(figures(tree), ["Ждёт решения", "Встречи к разбору", "Учтено встреч за месяц"]);
  assert.deepEqual(texts(tree, "ledger-inbox-value"), ["6", "2", "5"]);
  assert.deepEqual(texts(tree, "ledger-inbox-note"), ["", "1 ч 15 мин", ""]);
  assert.deepEqual(tree.filter(node => node.props.className === "ledger-inbox-row").map(node => node.props["aria-label"]),
    ["Встречи к разбору: 2", "Переводы между своими счетами: 1", "Очередь радара: 3"]);
  // The meetings that wait stand under the queue, each with its day, minutes and state.
  assert.deepEqual(tree.filter(node => node.type === "td" || node.props.className === "ledger-badge").map(node => node.text).filter(Boolean),
    ["09.12.2026", "Sync", "45 мин", "Нужна проверка", "10.12.2026", "Daily", "30 мин", "Готова"]);
  assert.deepEqual(tree.filter(node => node.type === "button" && node.props.className === "ledger-text-link").map(node => node.text), ["Разобрать во «Времени и встречах»"]);
});

test("a row opens its place; a group is chosen by its radio", () => {
  const opened: string[] = [], chosen: string[] = [];
  const tree = page({ onOpen: id => opened.push(id), onGroup: id => chosen.push(id) });
  for (const node of tree.filter(node => node.props.className === "ledger-inbox-row")) (node.props.onClick as () => void)();
  (tree.find(node => node.type === "button" && node.props.className === "ledger-text-link")!.props.onClick as () => void)();
  (tree.filter(node => node.props.role === "radio")[2]!.props.onClick as () => void)();
  assert.deepEqual(opened, ["meetings", "transfers", "radar", "meetings"]);
  assert.deepEqual(chosen, ["bank"]);
});

test("a group shows its rows only; the meetings stand under «Все» and «Встречи»", () => {
  const bank = page({ group: "bank" });
  assert.deepEqual(bank.filter(node => node.props.className === "ledger-inbox-row").map(node => node.props["aria-label"]), ["Переводы между своими счетами: 1"]);
  assert.equal(bank.some(node => node.type === "table"), false);
  assert.equal(page({ group: "meetings" }).some(node => node.type === "table"), true);
  assert.deepEqual(texts(page({ group: "documents" }), "ledger-inbox-empty"), ["В этой группе ничего не ждёт."]);
});

test("the meetings' queue that may be incomplete says why; more meetings than shown says how many", () => {
  const tree = page({ meetings: { status: "ready", value: { ...meetings, count: 11, problems: ["Плагин встреч недоступен."] } } });
  assert.deepEqual(tree.filter(node => node.props.role === "alert").map(node => node.text), ["Очередь встреч может быть неполной: Плагин встреч недоступен."]);
  assert.deepEqual(texts(tree, "ledger-inbox-more"), ["Показаны первые 2 из 11."]);
  // A count of a queue that may be incomplete is not the whole count: the figures say so.
  assert.deepEqual(texts(tree, "ledger-inbox-note"), ["", "1 ч 15 мин · очередь может быть неполной", "очередь может быть неполной"]);
});

test("without the time right the meetings' figures say so; a failed read is «нет данных»", () => {
  const denied = page({ sources: sources.map(source => source.id === "meetings" ? { id: source.id, data: { status: "denied" as const } } : source), meetings: { status: "denied" } });
  assert.deepEqual(texts(denied, "ledger-inbox-value"), ["не меньше 4", "—", "—"]);
  assert.deepEqual(texts(denied, "ledger-inbox-note"), ["Не всё доступно этому сеансу", "нет права на учёт времени", "нет права на учёт времени"]);
  assert.deepEqual(texts(denied, "ledger-inbox-denied"), ["Встречи доступны с правом на учёт времени."]);
  assert.equal(denied.some(node => node.type === "table"), false);
  const failed = page({ sources: sources.map(source => source.id === "meetings" ? { id: source.id, data: { status: "error" as const, message: "нет связи" } } : source),
    meetings: { status: "error", message: "нет связи" } });
  assert.deepEqual(texts(failed, "ledger-inbox-value"), ["не меньше 4", "нет данных", "нет данных"]);
  assert.deepEqual(failed.filter(node => node.props.className === "ledger-inbox-row").map(node => node.props["aria-label"])[0], "Встречи к разбору: не удалось прочитать");
});

test("while the sources are on their way the page says so once", () => {
  const tree = page({ sources: sources.map(source => ({ id: source.id, data: { status: "loading" as const } })), meetings: { status: "loading" } });
  assert.deepEqual(tree.filter(node => node.props.role === "status").map(node => node.text), ["Загрузка очереди…"]);
  assert.deepEqual(texts(tree, "ledger-inbox-value"), ["…", "…", "…"]);
});
