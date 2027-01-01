import { useMemo, useState } from "react";
import type { RoleVersion } from "../../core/domain/role-versions.ts";
import { serverName } from "./role-resources.tsx";
import type { RosterTranslator } from "./text.ts";

const lines = (text: string): string[] => text === "" ? [] : text.split("\n");

/** Общие строки без изменений остаются в тексте формы. Длина обоих текстов ограничена схемой роли. */
function commonLines(old: readonly string[], next: readonly string[]): Uint16Array[] {
  const lengths = Array.from({ length: old.length + 1 }, () => new Uint16Array(next.length + 1));
  for (let i = old.length - 1; i >= 0; i--) {
    const row = lengths[i]!;
    const after = lengths[i + 1]!;
    for (let j = next.length - 1; j >= 0; j--) {
      row[j] = old[i] === next[j] ? after[j + 1]! + 1 : Math.max(after[j]!, row[j + 1]!);
    }
  }
  return lengths;
}

function textDiff(before: string, after: string): string[] {
  if (before === after) return [];
  const old = lines(before), next = lines(after), lengths = commonLines(old, next);
  let i = 0, j = 0;
  const changed: string[] = [];
  while (i < old.length && j < next.length) {
    if (old[i] === next[j]) { i++; j++; }
    else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) changed.push("− " + old[i++]);
    else changed.push("+ " + next[j++]);
  }
  return [...changed, ...old.slice(i).map((line) => "− " + line), ...next.slice(j).map((line) => "+ " + line)];
}

export function selectionDiff(old: readonly string[], next: readonly string[]): string[] {
  return [
    ...old.filter((item) => !next.includes(item)).map((item) => "− " + item),
    ...next.filter((item) => !old.includes(item)).map((item) => "+ " + item),
  ];
}

export function RoleComparison({ t, current, previous }: {
  readonly t: RosterTranslator; readonly current: RoleVersion; readonly previous: readonly RoleVersion[];
}) {
  const [picked, pick] = useState("");
  const other = previous.find(({ version }) => String(version) === picked) ?? previous[0];
  const groups = useMemo(() => other === undefined ? [] : [
    { label: "roster.role.duties", lines: textDiff(other.duties, current.duties) },
    { label: "roster.role.instructions", lines: textDiff(other.instructions, current.instructions) },
    { label: "roster.resources.skills", lines: selectionDiff(other.selected.skills, current.selected.skills) },
    { label: "roster.resources.servers", lines: selectionDiff(other.selected.servers.map(serverName), current.selected.servers.map(serverName)) },
    { label: "roster.toolset.bridge", lines: selectionDiff(other.bridge ?? [], current.bridge ?? []) },
    { label: "roster.toolset.builtins", lines: selectionDiff(other.builtins ?? [], current.builtins ?? []) },
    { label: "roster.toolset.strict", lines: (other.strict ?? false) === (current.strict ?? false) ? [] :
      [current.strict ? t("roster.toolset.strict") : t("roster.toolset.all")] },
  ] as const, [current, other, t]);
  if (other === undefined) return null;
  return <section data-part="role-diff">
    <label data-part="field">
      <span>{t("roster.role.compare")}</span>
      <select value={String(other.version)} onChange={(event) => pick(event.currentTarget.value)}>
        {previous.map(({ version, toolsetOrigin }) => <option key={version} value={version}>{t("roster.version", { revNo: version })}
          {toolsetOrigin === "default" && ` · ${t("roster.toolset.defaultVersion")}`}</option>)}
      </select>
    </label>
    {current.toolsetOrigin === "default" && <p data-part="muted">{t("roster.toolset.defaultVersion")}</p>}
    {groups.filter((group) => group.lines.length > 0).map(({ label, lines }) => <div key={label}>
      <strong>{t(label)}</strong>
      <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </div>)}
  </section>;
}
