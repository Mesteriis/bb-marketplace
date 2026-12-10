import { useEffect, useId, useRef, useState } from "react";
import { territories, territoryDecision, type Territory } from "../../core/spain-tax/clients.ts";
import { Button } from "../kit/button.tsx";
import { Notice } from "../kit/notice.tsx";
import type { RegistryOperations } from "./types.ts";

const labels: Record<Territory, string> = { canarias: "Канары", ceuta: "Сеута", melilla: "Мелилья" };

/**
 * A Spanish business client's territory outside IVA (tax audit report C, item 7): only the owner's mark gives invoices
 * without IVA and box 120; the address's postal code is a hint and changes no sum.
 */
export function ClientTerritory({ clientId, address, operations, canEdit }: {
  clientId: string; address?: string; canEdit: boolean;
  operations: Pick<RegistryOperations, "territory" | "setTerritory">;
}) {
  const [state, setState] = useState<{ territory: Territory | null; hint: string | null }>();
  const [choice, setChoice] = useState<Territory | "">("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const selectId = useId();
  // The operations object may be rebuilt on every render of the screen: the read follows the client, not its identity.
  const ports = useRef(operations);
  ports.current = operations;
  useEffect(() => {
    let live = true;
    setError(undefined);
    ports.current.territory!({ clientId }).then(
      value => { if (live) { setState(value); setChoice(value.territory ?? ""); } },
      (reason: unknown) => { if (live) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { live = false; };
  }, [clientId, address, revision]);

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await ports.current.setTerritory!({ clientId, territory: choice || null });
      setRevision(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const changed = state !== undefined && (choice || null) !== state.territory;
  return <section className="ledger-client-territory" aria-label="Территория для IVA">
    <h3>Территория для IVA</h3>
    {canEdit && operations.setTerritory
      ? <div className="ledger-client-territory-row">
        <span className="ledger-client-territory-field"><label htmlFor={selectId}>Клиент находится</label>
          <select id={selectId} value={choice} disabled={!state || busy} onChange={event => setChoice(event.target.value as Territory | "")}>
            <option value="">На территории IVA (не задано)</option>
            {territories.map(territory => <option key={territory} value={territory}>{labels[territory]}</option>)}
          </select>
        </span>
        <Button rank="secondary" disabled={!changed || busy} onClick={() => void save()}>Сохранить территорию</Button>
      </div>
      : <p>{state?.territory ? labels[state.territory] : "На территории IVA"}</p>}
    {state?.territory && <p>{territoryDecision(state.territory)} База — в поле 120 модели 303. Выпущенные раньше счета не меняются.</p>}
    {state?.hint && <Notice tone="warning">{state.hint}</Notice>}
    {error && <Notice tone="error">{error}</Notice>}
  </section>;
}
