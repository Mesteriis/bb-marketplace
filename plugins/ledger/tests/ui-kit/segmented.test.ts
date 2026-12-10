import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { Segmented } from "../../src/ui/kit/segmented.ts";
import { elements } from "./tree.ts";

const options = [{ id: "ES", label: "Испания" }, { id: "RU", label: "Россия" }, { id: "all", label: "Все" }];

test("a radio group: the chosen option is checked and is the one Tab reaches", () => {
  const all = elements(h(Segmented, { label: "Регион", options, value: "RU", onChange: () => undefined }));
  assert.deepEqual([all[0].type, all[0].props.role, all[0].props["aria-label"]], ["div", "radiogroup", "Регион"]);
  const radios = all.filter(node => node.props.role === "radio");
  assert.deepEqual(radios.map(node => [node.type, node.text, node.props["aria-checked"], node.props.tabIndex]),
    [["button", "Испания", false, -1], ["button", "Россия", true, 0], ["button", "Все", false, -1]]);
});

test("a click chooses; arrows move the choice round and take the focus along", () => {
  const chosen: string[] = [];
  const focused: number[] = [];
  const all = elements(h(Segmented, { label: "Регион", options, value: "RU", onChange: id => chosen.push(id) }));
  (all.filter(node => node.props.role === "radio")[0].props.onClick as () => void)();
  const key = (name: string) => (all[0].props.onKeyDown as (event: unknown) => void)({
    key: name, preventDefault: () => undefined,
    currentTarget: { querySelectorAll: () => options.map((_, index) => ({ focus: () => focused.push(index) })) },
  });
  key("ArrowRight");
  key("ArrowLeft");
  key("Enter");
  assert.deepEqual(chosen, ["ES", "all", "ES"]);
  assert.deepEqual(focused, [2, 0]);
});
