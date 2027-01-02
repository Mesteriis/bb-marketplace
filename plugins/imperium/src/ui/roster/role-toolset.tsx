import { CODE_GRAPH_TOOL, ROLE_BUILTINS } from "../../core/domain/role-toolset-defaults.ts";
import { ROLE_BRIDGE_LIMIT, toolMatches, type ResourceTool } from "../../core/domain/role-resources.ts";
import type { RoleDetails } from "../../core/domain/role-versions.ts";
import type { RoleEdit } from "../ports.ts";
import { ResourceList } from "./role-resources.tsx";
import { Check } from "./fields.tsx";
import type { RosterTranslator } from "./text.ts";

export function ToolsetControls({ t, input, busy, update }: {
  t: RosterTranslator; input: RoleEdit; busy: boolean; update: (input: RoleEdit) => void;
}) {
  const builtins = input.builtins ?? [];
  return <>
    <Check label={t("roster.toolset.strict")} checked={input.strict === true} disabled={busy}
      onChange={strict => update({ ...input, strict })} />
    <fieldset>
      <legend>{t("roster.toolset.builtins")}</legend>
      <div data-part="role-builtin-options">
        {ROLE_BUILTINS.map(tool => <Check key={tool} label={tool} checked={builtins.includes(tool)} disabled={busy}
          onChange={checked => update({ ...input, builtins: checked ? [...builtins, tool].sort() : builtins.filter(name => name !== tool) })} />)}
      </div>
    </fieldset>
  </>;
}

export function BridgeControls({ t, tools, selected, busy, update }: {
  t: RosterTranslator; tools?: readonly ResourceTool[]; selected: readonly string[];
  busy: boolean; update: (names: readonly string[]) => void;
}) {
  const label = (name: string) => name === CODE_GRAPH_TOOL ? t("roster.toolset.graph") : name;
  const choices = tools?.map(({ name, pluginName }) => ({ value: name, label: label(name), detail: pluginName })) ?? [];
  const missing = tools && selected.filter(name => !tools.some(tool => toolMatches(name, tool.name)));
  return <ResourceList t={t} busy={busy} compact limit={ROLE_BRIDGE_LIMIT} missing={missing}
    label={t("roster.toolset.bridge")} searchLabel={t("roster.toolset.findBridge")}
    empty={t(tools ? "roster.toolset.noBridge" : "roster.toolset.bridgeMissing")}
    choices={choices.filter(choice => !selected.some(name => name !== choice.value && toolMatches(name, choice.value)))}
    chosen={selected.map(name => ({ value: name, label: label(name),
      ...(name.endsWith("_") ? { detail: t("roster.toolset.prefix") } : {}) }))}
    add={name => update([...selected, name].sort())} remove={name => update(selected.filter(tool => tool !== name))} />;
}

const fallbackReasons = new Map<string, Parameters<RosterTranslator>[0]>([
  ["toolset_workspace_unavailable", "roster.toolset.workspaceUnavailable"],
  ["toolset_claude_unavailable", "roster.toolset.claudeUnavailable"],
  ["toolset_tracked_settings", "roster.toolset.trackedSettings"],
  ["toolset_path_conflict", "roster.toolset.pathConflict"],
  ["toolset_settings_invalid", "roster.toolset.settingsInvalid"],
  ["toolset_not_ignored", "roster.toolset.notIgnored"],
  ["toolset_budget_exhausted", "roster.toolset.budgetExhausted"],
  ["toolset_preparation_failed", "roster.toolset.preparationFailed"],
]);

export function ToolsetStatus({ t, data }: { t: RosterTranslator; data: RoleDetails }) {
  const status = data.latestToolset;
  const fallback = status?.reason ?? data.previousToolsetReason;
  const reason = fallbackReasons.get(fallback ?? "") ?? "roster.toolset.prepareFailed";
  return <section data-part="role-toolset-status">
    <small>{data.startupTokens === undefined ? t("roster.toolset.unmeasured")
      : t("roster.toolset.tokens", { count: new Intl.NumberFormat("ru").format(data.startupTokens) })}</small>
    {(status?.state === "full" || fallback) && <p role="status">{t(status?.state === "full" ? "roster.toolset.full" : "roster.toolset.previousFull")} · {t(reason)}</p>}
    {status && status.missing.length > 0 && <p>{t("roster.toolset.lastMissing", { names: status.missing.join(", ") })}</p>}
  </section>;
}
