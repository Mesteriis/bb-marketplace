// «Перейти» (docs/specs/2026-12-13-ui-goto-design.md): the sections of the navigation, two actions, and — with the
// registry right — the clients and the contracts of the session's registry read (the context bar's own, cached).
import { useEffect, useState } from "react";
import { areas, subSections } from "../../../ui/shell/areas.ts";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import { GotoDialog } from "../../../ui/goto/index.tsx";
import { gotoItems, type GotoItem } from "../../../ui/goto/model.ts";
import { sessionRegistry } from "./context-bar.tsx";
import type { LedgerScreenProps } from "./index.ts";
import { registrySchema, type RegistryCatalog } from "./registry-catalog.ts";

/** Every section once, in the navigation's order, with its area's name; an area of one section is that section. */
const sections = areas.flatMap(area => {
  const own = subSections(area.id);
  return own.length ? own.map(row => ({ id: row.id, title: row.title, area: area.title })) : [{ id: area.sections[0], title: area.title, area: area.title }];
});

export function ConnectedGoto({ session, call, setContext, navigate, newInvoice, onClose }: Pick<LedgerScreenProps, "session" | "call" | "setContext" | "navigate"> & {
  newInvoice(): void; onClose(): void;
}) {
  const [catalog, setCatalog] = useState<RegistryCatalog | null>(null);
  useEffect(() => {
    if (!session.scopes.includes("registry")) return;
    let shown = true;
    // Without the registry the sections and the actions are still there: a failed read hides only the names.
    sessionRegistry(session, call).then(value => { if (shown) setCatalog(registrySchema.parse(value)); }, () => undefined);
    return () => { shown = false; };
  }, [session, call]);
  const clients = catalog?.clients.flatMap(row => row.kind === "client" ? [{ id: row.id, title: row.name }] : []) ?? [];
  const items = gotoItems({
    sections, clients,
    actions: [{ id: "invoice", title: "Новый счёт" }, { id: "close", title: "Закрыть месяц" }],
    contracts: catalog?.contracts.flatMap(row => row.kind === "contract"
      ? [{ id: row.id, title: row.reference, clientId: row.clientId, client: clients.find(client => client.id === row.clientId)?.title ?? "" }] : []) ?? [],
  });
  const choose = (item: GotoItem) => {
    onClose();
    if (item.kind === "action") return item.id === "invoice" ? newInvoice() : navigate("close");
    if (item.kind === "section") return navigate(item.id as LedgerSection);
    const client = clients.find(row => row.id === (item.kind === "client" ? item.id : item.clientId));
    if (!client) return;
    // As the context bar does: a client of its own resets the contract and the project; a contract chooses its client.
    setContext(current => item.kind === "client"
      ? { period: current.period, autoChecked: current.autoChecked, business: current.business, client: { id: client.id, label: client.title } }
      : { ...current, client: { id: client.id, label: client.title }, contract: { id: item.id, label: item.title }, project: undefined, account: undefined });
    navigate(item.kind === "client" ? "clients" : "contracts");
  };
  return <GotoDialog items={items} onChoose={choose} onClose={onClose} />;
}
