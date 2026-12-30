import type { SchemeLink } from "./scheme-geometry.ts";

type ExportNode = { readonly id: string; readonly title: string };
type ExportLink = SchemeLink & { readonly label?: string };
type ExportScene = { readonly nodes: readonly ExportNode[]; readonly links: readonly ExportLink[] };
export type SchemeExportFormat = "mermaid" | "likec4";

const flat = (value: string): string => value.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, " ").replace(/[\ud800-\udfff]/gu, "�");
const mermaid = (value: string): string => '"' + flat(value).replace(/["'<>#[\]{}|&`\\]/g, char => `#${char.charCodeAt(0)};`) + '"';
const likec4 = (value: string): string => "'" + flat(value).replace(/['\\]/g, char => "\\" + char) + "'";

function relationships(links: readonly ExportLink[], ids: ReadonlyMap<string, string>, format: SchemeExportFormat): string[] {
  return links.flatMap(({ a, b, count, back, label: caption }) => {
    const from = ids.get(a);
    const to = ids.get(b);
    if (from === undefined || to === undefined) return [];
    const label = caption ?? (back > 0 ? `${count} / ${back}` : String(count));
    if (format === "likec4") return [`  ${from} ${back ? "<->" : "->"} ${to} ${likec4(label)}`];
    return [`  ${from} ${back ? "<-->" : "-->"}|${mermaid(label)}| ${to}`];
  });
}

export function exportScheme(scene: ExportScene, format: SchemeExportFormat): string {
  const ids = new Map(scene.nodes.map(({ id }, index) => [id, "n" + (index + 1)]));
  const edges = relationships(scene.links, ids, format);
  if (format === "likec4") {
    const nodes = scene.nodes.map(({ id, title }) => `  ${ids.get(id)} = component ${likec4(title)}`);
    return ["specification {", "  element component", "}", "model {", ...nodes, ...edges, "}",
      "views {", "  view overview {", "    include *", "  }", "}", ""].join("\n");
  }
  const nodes = scene.nodes.map(({ id, title }) => `  ${ids.get(id)}[${mermaid(title)}]`);
  return ["flowchart TD", ...nodes, ...edges, ""].join("\n");
}
