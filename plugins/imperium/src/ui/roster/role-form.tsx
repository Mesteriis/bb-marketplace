// A new role within the template of a department (P4-15, outcome 4 and 5). The server decides; the form only offers.
import { useSyncExternalStore, type FormEvent } from "react";
import type { RosterOptions } from "../../core/application/view/roster-read.ts";
import type { NewRole, RosterPort } from "../ports.ts";
import type { RoleFields, Edit } from "./edits.tsx";
import { Choice, namedWell, Report, TextField } from "./fields.tsx";
import { chosenRights, rightsFor } from "./rights-model.ts";
import { RightsPicker } from "./rights-picker.tsx";
import { rosterCommandsOf } from "./roster-commands.ts";
import { nameOf, type RosterTranslator } from "./text.ts";

const SLOT = "role";

export function RoleForm({ edit, t, port, options }: { readonly edit: Edit<RoleFields>; readonly t: RosterTranslator; readonly port: RosterPort; readonly options: RosterOptions }) {
  const commands = rosterCommandsOf(port);
  const outcome = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(SLOT));
  const { name, department, cleared } = edit.value ?? { name: "", department: options.departments[0]?.department ?? "", cleared: [] };
  const discard = () => {
    edit.update(undefined);
    commands.forget(SLOT);
  };
  const rows = rightsFor(department, cleared, options);
  const permissions = chosenRights(rows);
  const off = outcome?.kind === "sending" || !namedWell(name) || permissions.length === 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (off) return;
    const body = { name: name.trim(), department, permissions };
    edit.submitting(body);
    commands.send<NewRole>(SLOT, body, (input, id) => port.createRole(input, id));
  };
  return (
    <form data-part="form" onSubmit={submit}>
      <h4>{t("roster.role.new")}</h4>
      <TextField label={t("roster.role.name")} value={name} onChange={(name) => edit.update({ name, department, cleared })} />
      <Choice t={t} label={t("roster.role.department")} empty={t("roster.agent.choose")} value={department}
        options={options.departments.map((one) => ({ value: one.department, label: nameOf(t, "department", one.department) }))}
        onChange={(department) => edit.update({ name, department, cleared: [] })} />
      <RightsPicker t={t} rows={rows} onToggle={(action, on) => edit.update({ name, department, cleared: on ? cleared.filter((one) => one !== action) : [...cleared, action] })} />
      {namedWell(name) ? null : <p data-part="muted">{t("roster.name.required")}</p>}
      {permissions.length > 0 ? null : <p data-part="muted">{t("roster.role.noRights")}</p>}
      <div data-part="buttons">
        {edit.value && <button type="button" onClick={discard}>{t("common.cancel")}</button>}
        <button type="submit" aria-disabled={off}>{t("roster.role.save")}</button>
      </div>
      <Report t={t} outcome={edit.value && outcome?.kind === "saved" ? undefined : outcome} />
    </form>
  );
}
