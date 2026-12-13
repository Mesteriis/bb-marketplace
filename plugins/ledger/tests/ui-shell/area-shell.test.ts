// The shell's three parts as element trees: the plugin has no react-dom of its own, and these parts hold no state.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h, isValidElement, type ReactNode } from "react";
import { PageHead } from "../../src/ui/shell/page-head.ts";
import { SubNav } from "../../src/ui/shell/sub-nav.ts";
import { TopBar, TopBarBusy } from "../../src/ui/shell/top-bar.ts";

interface Node { type: string; props: Record<string, unknown>; text: string }

/** Every host element of a tree, depth first, with its own text. */
function elements(node: ReactNode, out: Node[] = []): Node[] {
  if (Array.isArray(node)) { for (const child of node) elements(child, out); return out; }
  if (!isValidElement(node)) return out;
  const { children, ...props } = node.props as { children?: ReactNode } & Record<string, unknown>;
  if (typeof node.type === "function") return elements((node.type as (props: unknown) => ReactNode)(node.props), out);
  const own = (Array.isArray(children) ? children : [children]).filter(child => typeof child === "string" || typeof child === "number").join("");
  out.push({ type: String(node.type), props, text: own });
  return elements(children, out);
}
const noop = () => undefined;

test("the sub-navigation of «Работа и счета»: six buttons, the current one marked", () => {
  const all = elements(h(SubNav, { area: "work", section: "clients", onNavigate: noop }));
  assert.deepEqual([all[0].type, all[0].props["aria-label"]], ["nav", "Подразделы"]);
  const buttons = all.filter(node => node.type === "button");
  assert.deepEqual(buttons.map(node => node.text), ["Счета", "Месяц договора", "Клиенты", "Договоры", "Расходы и компенсации", "Закрытие месяца"]);
  assert.deepEqual(buttons.map(node => node.props["aria-current"]), [undefined, undefined, "page", undefined, undefined, undefined]);
  assert.ok(buttons.every(node => node.props.type === "button"));
});

test("a button of the sub-navigation opens its section", () => {
  const opened: string[] = [];
  const buttons = elements(h(SubNav, { area: "taxes", section: "spainTax", onNavigate: id => opened.push(id) })).filter(node => node.type === "button");
  // «Сводка», «Налоги Испании», «IRPF», …: the third button.
  (buttons[2].props.onClick as () => void)();
  assert.deepEqual(opened, ["irpf"]);
});

test("an area whose only section carries its title has no sub-navigation", () => {
  assert.deepEqual(elements(h(SubNav, { area: "overview", section: "overview", onNavigate: noop })), []);
});

test("Inbox shows its queue and, beside it, the screen that writes the time", () => {
  const buttons = elements(h(SubNav, { area: "inbox", section: "time", onNavigate: noop })).filter(node => node.type === "button");
  assert.deepEqual(buttons.map(node => [node.text, node.props["aria-current"]]), [["Очередь", undefined], ["Разбор", undefined], ["Сроки", undefined], ["Время и встречи", "page"]]);
});

test("the page head: the area's title as h1 and its subtitle, actions beside", () => {
  const all = elements(h(PageHead, { titleId: "t", area: "taxes", section: "irpf", actions: h("button", { type: "button" }, "Выйти") }));
  assert.deepEqual(all.filter(node => node.type === "h1").map(node => [node.props.id, node.text]), [["t", "Налоги"]]);
  // The section's own name is part of the heading for a screen reader: eight sub-sections must not all read «Налоги».
  assert.deepEqual(all.filter(node => node.type === "span").map(node => [node.props.className, node.text]), [["ledger-visually-hidden", " — IRPF"]]);
  assert.deepEqual(all.filter(node => node.type === "p").map(node => node.text), ["Резервы, прогноз, уплата и сроки"]);
  assert.deepEqual(all.filter(node => node.type === "button").map(node => node.text), ["Выйти"]);
});

test("the page head of a section that carries its area's title names it once", () => {
  const all = elements(h(PageHead, { titleId: "t", area: "overview", section: "overview" }));
  assert.deepEqual(all.filter(node => node.type === "h1").map(node => node.text), ["Обзор"]);
  assert.deepEqual(all.filter(node => node.type === "span"), []);
});

test("the top bar: the crumb «Ledger › area» and the action passed in", () => {
  const all = elements(h(TopBar, { area: "taxes", action: h("button", { type: "button" }, "Новый счёт") }));
  assert.deepEqual(all.filter(node => node.type === "nav").map(node => node.props["aria-label"]), ["Путь"]);
  assert.deepEqual(all.filter(node => node.type === "span" && !node.props["aria-hidden"]).map(node => node.text), ["Ledger"]);
  assert.deepEqual(all.filter(node => node.type === "strong").map(node => [node.text, node.props["aria-current"]]), [["Налоги", "page"]]);
  assert.deepEqual(all.filter(node => node.type === "button").map(node => node.text), ["Новый счёт"]);
});

test("the top bar says «Обновляется…» while a request lasts, in a region a screen reader follows; nothing at rest", () => {
  const region = (busy: boolean) => elements(h(TopBar, { area: "taxes", busy: h(TopBarBusy, { busy }) }))
    .filter(node => node.props.className === "ledger-topbar-busy" || node.type === "p").map(node => [node.type, node.props["aria-live"], node.props["data-busy"], node.text]);
  assert.deepEqual(region(false), [["div", "polite", undefined, ""], ["p", undefined, undefined, ""]]);
  assert.deepEqual(region(true), [["div", "polite", true, ""], ["p", undefined, undefined, "Обновляется…"]]);
  assert.deepEqual(elements(h(TopBar, { area: "taxes" })).filter(node => node.props.className === "ledger-topbar-busy"), []);
});
