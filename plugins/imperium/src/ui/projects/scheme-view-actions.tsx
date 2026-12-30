import { useMemo } from "react";
import type { SchemeChoice, SchemeVariant, SchemeViewData } from "../../core/application/view/project-scheme.ts";
import { exportScheme, type SchemeExportFormat } from "../../core/domain/scheme-export.ts";
import { nodeTitle } from "./scheme-view-diagram.tsx";
import { projectsT as t } from "./server-badge.tsx";

export type SchemeMode = "actual" | SchemeVariant["kind"];
const modes = ["actual", "proposed", "difference"] as const;

export function SchemeVariants({ choices, selected, mode, choose, show }: {
  choices: readonly SchemeChoice[]; selected: string | undefined; mode: SchemeMode;
  choose(id: string): void; show(mode: SchemeMode): void;
}) {
  if (choices.length === 0) return null;
  return <div className="scheme-view-actions">
    <div role="group" aria-label={t("projects.scheme.modes")}>
      {modes.map(key => <button key={key} type="button" aria-pressed={mode === key}
        onClick={() => show(key)}>{t(key === "actual" ? "projects.scheme.title" : `projects.scheme.${key}`)}</button>)}
    </div>
    {choices.length > 1 && <label>{t("projects.scheme.request")} <select value={selected}
      onChange={event => choose(event.currentTarget.value)}>
      {choices.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
    </select></label>}
  </div>;
}

const formats = [["mermaid", "Mermaid", "architecture.mmd"], ["likec4", "LikeC4", "architecture.c4"]] as const;

function dataLink(scene: Parameters<typeof exportScheme>[0], format: SchemeExportFormat): string {
  return "data:text/plain;charset=utf-8," + encodeURIComponent(exportScheme(scene, format));
}

export function SchemeDownload({ scene }: { scene: SchemeViewData }) {
  const { nodes, links, rules } = scene;
  const files = useMemo(() => {
    const relations = rules?.map(({ from, to, why, state }) => ({
      a: from, b: to, count: 0, back: 0, label: t(`projects.scheme.rule.${state}`) + " · " + why,
    })) ?? links;
    const scene = { nodes: nodes.map(node => ({ ...node, title: nodeTitle(node) })), links: relations };
    return formats.map(([format, title, name]) => ({ title, name, url: dataLink(scene, format) }));
  }, [nodes, links, rules]);
  return <details data-scheme-download="">
    <summary>{t("projects.scheme.download")}</summary>
    <ul>{files.map(({ title, name, url }) => <li key={name}><a href={url} download={name}>{title}</a></li>)}</ul>
  </details>;
}
