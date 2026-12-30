import { expect, it } from "vitest";
import { exportScheme } from "./scheme-export.ts";

const scene = {
  nodes: [{ id: 'a"]\nclick', title: 'Веб "A" #<x>' }, { id: "b", title: "О'Брайен \\ сеть" }],
  links: [{ a: 'a"]\nclick', b: "b", count: 12, back: 2 }],
};
it("Mermaid экранирует подписи, исходные ключи не попадают в синтаксис", () => {
  expect(exportScheme(scene, "mermaid")).toBe(
    'flowchart TD\n  n1["Веб #34;A#34; #35;#60;x#62;"]\n  n2["О#39;Брайен #92; сеть"]\n  n1 <-->|"12 / 2"| n2\n',
  );
});
it("LikeC4 экранирует кавычки и обратную косую и строит объявленное представление", () => {
  expect(exportScheme(scene, "likec4")).toBe(
    "specification {\n  element component\n}\nmodel {\n  n1 = component 'Веб \"A\" #<x>'\n  n2 = component 'О\\'Брайен \\\\ сеть'\n  n1 <-> n2 '12 / 2'\n}\nviews {\n  view overview {\n    include *\n  }\n}\n",
  );
});

it("подпись правила проходит то же экранирование, что и название", () => {
  const rule = { a: 'a"]\nclick', b: "b", count: 0, back: 0, label: 'Правило\n"сеть" | <x>' };
  const declared = { ...scene, links: [rule] };
  expect(exportScheme(declared, "mermaid")).toContain('  n1 -->|"Правило #34;сеть#34; #124; #60;x#62;"| n2\n');
  expect(exportScheme(declared, "likec4")).toContain(`  n1 -> n2 'Правило "сеть" | <x>'\n`);
});
