// A neighbouring sub-page in a short form: its sum, its lines, «Открыть»; a neighbour that loads or fails says so in
// its own card and does not stop the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement as h } from "react";
import { NearCard } from "../../src/ui/shell/near.ts";
import { elements } from "../ui-kit/tree.ts";

const view = { value: "2 500,00 €", tone: "success" as const, note: "Свободно · Испания", rows: [{ label: "На счетах", value: "4 000,00 €" }] };

test("a neighbour: the title, the note, the sum, its lines and the way to open it", () => {
  let opened = 0;
  const all = elements(h(NearCard, { title: "Конверты", data: { status: "ready", value: view }, onOpen: () => { opened++; } }));
  assert.deepEqual([all[0].type, all[0].props["aria-label"]], ["section", "Рядом: Конверты"]);
  assert.deepEqual(all.filter(node => ["h2", "p", "strong", "dt", "dd"].includes(node.type)).map(node => [node.type, node.text]),
    [["h2", "Конверты"], ["p", "Свободно · Испания"], ["strong", "2 500,00 €"], ["dt", "На счетах"], ["dd", "4 000,00 €"]]);
  const open = all.find(node => node.type === "button")!;
  assert.deepEqual([open.text, open.props["aria-label"]], ["Открыть", "Открыть: Конверты"]);
  (open.props.onClick as () => void)();
  assert.equal(opened, 1);
});

test("a neighbour that loads or fails names it in its card; «Открыть» stays", () => {
  const states = (data: Parameters<typeof NearCard>[0]["data"]) => elements(h(NearCard, { title: "Бюджет", data, onOpen: () => undefined }))
    .filter(node => node.props.role === "status" || node.props.role === "alert" || node.type === "button" || node.type === "strong").map(node => [node.props.role ?? node.type, node.text]);
  assert.deepEqual(states({ status: "loading" }), [["button", "Открыть"], ["status", "Загрузка…"]]);
  assert.deepEqual(states({ status: "error", message: "Бюджет недоступен" }), [["button", "Открыть"], ["alert", "Бюджет недоступен"]]);
});

test("a neighbour with a second sum and a stamp: the stamp by the title, the second sum after the lines with its own note and ink", () => {
  const all = elements(h(NearCard, { title: "Конверты", stamp: "сейчас", onOpen: () => undefined,
    data: { status: "ready", value: { ...view, also: { note: "Свободно · Россия", value: "−100,00 ₽", tone: "error" as const } } } }));
  assert.deepEqual(all.filter(node => node.props.className === "ledger-near-stamp").map(node => node.text), ["сейчас"]);
  assert.deepEqual(all.filter(node => ["p", "strong"].includes(node.type)).map(node => [node.type, node.text, node.props["data-tone"]]),
    [["p", "Свободно · Испания", undefined], ["strong", "2 500,00 €", "success"], ["p", "Свободно · Россия", undefined], ["strong", "−100,00 ₽", "error"]]);
});

test("a sum that has just changed is marked, each sum on its own; at rest nothing is", () => {
  const data = { status: "ready" as const, value: { ...view, also: { note: "Свободно · Россия", value: "−100,00 ₽", tone: "error" as const } } };
  const marks = (props: { changed?: boolean; alsoChanged?: boolean }) => elements(h(NearCard, { title: "Конверты", data, onOpen: () => undefined, ...props }))
    .filter(node => node.type === "strong").map(node => [node.text, node.props["data-changed"]]);
  assert.deepEqual(marks({}), [["2 500,00 €", undefined], ["−100,00 ₽", undefined]]);
  assert.deepEqual(marks({ changed: true }), [["2 500,00 €", true], ["−100,00 ₽", undefined]]);
  assert.deepEqual(marks({ changed: false, alsoChanged: true }), [["2 500,00 €", undefined], ["−100,00 ₽", true]]);
});
