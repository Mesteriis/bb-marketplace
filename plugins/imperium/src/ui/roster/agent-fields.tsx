// The fields a new agent and a changed draft share (P4-15, outcome 5 and 6): role, model, Imperium tools, host.
import { canReport } from "../kit/executor-model.tsx";
import type { ModelChoice, RoleView, RosterOptions } from "../../core/application/view/roster-read.ts";
import type { RosterPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { Check, Choice, ReadFailed } from "./fields.tsx";
import type { Outcome } from "./roster-commands.ts";
import type { RosterTranslator } from "./text.ts";

/** `undefined`: not read yet; `null`: no source. */
export interface Sources {
  readonly roles: readonly RoleView[] | null | undefined;
  readonly models: readonly ModelChoice[] | null | undefined;
}

export const connected = ({ roles, models }: Sources): boolean => Array.isArray(roles) && Array.isArray(models);

export const modelKey = ({ providerId, modelId }: ModelChoice): string => `${providerId}:${modelId}`;
export const modelOf = (models: Sources["models"], key: string): ModelChoice | undefined => models?.find((model) => canReport(model.providerId) && modelKey(model) === key);

export function SourceFields({ t, sources, roles, emptyRole, emptyModel, roleId, model, onRole, onModel }: {
  readonly t: RosterTranslator;
  readonly sources: Sources;
  /** The roles offered: those of the source, or of them the ones of one department. */
  readonly roles: Sources["roles"];
  /** What an empty choice means, for each of the two. */
  readonly emptyRole: string;
  readonly emptyModel: string;
  readonly roleId: string;
  readonly model: string;
  readonly onRole: (roleId: string) => void;
  readonly onModel: (key: string) => void;
}) {
  const models = sources.models;
  const option = (one: ModelChoice) => ({ value: modelKey(one), label: modelKey(one) });
  const blocked = models?.filter(one => !canReport(one.providerId)).map(option);
  return (
    <div data-part="sources">
      <Choice t={t} label={t("roster.agent.role")} empty={emptyRole} value={roleId} onChange={onRole}
        options={roles && roles.map((role) => ({ value: role.roleId, label: role.name }))} />
      <Choice t={t} label={t("roster.agent.model")} empty={emptyModel} value={model} onChange={onModel}
        options={models && models.filter(one => canReport(one.providerId)).map(option)}
        unavailable={blocked?.length ? { label: t("roster.model.unavailable"), options: blocked } : undefined} />
    </div>
  );
}

export function ToolBoxes({ t, options, chosen, onChange }: {
  readonly t: RosterTranslator;
  readonly options: RosterOptions;
  readonly chosen: readonly string[];
  readonly onChange: (tools: readonly string[]) => void;
}) {
  const all = options.tools.map((tool) => tool.id);
  return (
    <fieldset data-part="tools">
      <legend>{t("roster.agent.tools")}</legend>
      {options.tools.map((tool) => (
        <Check key={tool.id} label={t(tool.titleKey)} checked={chosen.includes(tool.id)}
          onChange={(on) => onChange(all.filter((id) => (id === tool.id ? on : chosen.includes(id))))} />
      ))}
    </fieldset>
  );
}

/** The host is asked about only after the server has said it cannot choose one, or has not known the chosen one. */
export const asksHost = (outcome: Outcome | undefined, hostId: string): boolean =>
  hostId !== "" || (outcome?.kind === "refused" && (outcome.refusal.code === "host_required" || outcome.refusal.code === "host_unknown"));

export function HostField({ t, port, value, onChange }: {
  readonly t: RosterTranslator;
  readonly port: RosterPort;
  readonly value: string;
  readonly onChange: (hostId: string) => void;
}) {
  const hosts = useRead(() => port.hosts(), "hosts");
  if (hosts.failed) return <ReadFailed t={t} text={t("roster.agent.noHosts")} retry={hosts.load} />;
  if (hosts.data !== undefined && (hosts.data === null || hosts.data.length === 0)) return <p role="status">{t("roster.agent.noHosts")}</p>;
  return (
    <Choice t={t} label={t("roster.agent.host")} empty={t("roster.agent.choose")} value={value} onChange={onChange}
      options={hosts.data?.map((hostId) => ({ value: hostId, label: hostId }))} />
  );
}
