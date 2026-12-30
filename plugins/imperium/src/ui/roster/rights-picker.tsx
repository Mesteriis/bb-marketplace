// The rights of a role form (P4-15): what the template of the department allows, and what it forbids.
import { Check } from "./fields.tsx";
import type { RightRow } from "./rights-model.ts";
import { nameOf, type RosterTranslator } from "./text.ts";

export function RightsPicker({ t, rows, onToggle }: {
  readonly t: RosterTranslator;
  readonly rows: readonly RightRow[];
  readonly onToggle: (action: string, on: boolean) => void;
}) {
  return (
    <fieldset data-part="rights">
      <legend>{t("roster.role.rights")}</legend>
      {rows.filter((row) => row.state !== "denied").map(({ action, state }) => {
        const right = nameOf(t, "right", action);
        return (
          <Check key={action} label={right}
            checked={state === "on"} onChange={(on) => onToggle(action, on)} />
        );
      })}
      {rows.some((row) => row.state === "denied") && <details>
        <summary>{t("roster.denied")}</summary>
        {rows.filter((row) => row.state === "denied").map(({ action }) =>
          <label key={action} data-part="check"><input type="checkbox" disabled />{t("roster.right.denied", { right: nameOf(t, "right", action) })}</label>)}
      </details>}
    </fieldset>
  );
}
