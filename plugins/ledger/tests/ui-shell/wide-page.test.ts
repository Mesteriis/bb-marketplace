// The wide dashboard's frame for a page with neighbours: the page in the centre, the neighbouring sub-pages in an
// aside of their own; without neighbours — the page alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { WidePage } from "../../src/ui/shell/wide-page.ts";
import { elements } from "../ui-kit/tree.ts";

test("a page with neighbours: the centre, then an aside named for them", () => {
  const all = elements(h(WidePage, { near: h("p", null, "Сосед") }, h("p", null, "Страница")));
  assert.deepEqual(all.filter(node => node.props.className).map(node => [node.type, node.props.className, node.props["aria-label"]]),
    [["div", "ledger-wide", undefined], ["div", "ledger-wide-centre", undefined], ["aside", "ledger-wide-context", "Соседние разделы"]]);
  assert.deepEqual(all.filter(node => node.type === "p").map(node => node.text), ["Страница", "Сосед"]);
});

test("a page without neighbours stands alone: no empty aside", () => {
  const all = elements(h(WidePage, { near: null }, h("p", null, "Страница")));
  assert.deepEqual(all.filter(node => node.type === "aside" || node.type === "div").length, 0);
  assert.deepEqual(all.filter(node => node.type === "p").map(node => node.text), ["Страница"]);
});
