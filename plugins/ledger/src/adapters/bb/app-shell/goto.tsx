// «Перейти» (docs/specs/2026-12-13-ui-goto-design.md): the sections of the navigation, two actions, and — with the
// registry right — the clients and the contracts of the session's registry read (the context bar's own, cached).
import { useEffect, useState } from "react";
import { areas, subSections } from "../../../ui/shell/areas.ts";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import { GotoDialog } from "../../../ui/goto/index.tsx";
import { gotoItems, type GotoItem } from "../../../ui/goto/model.ts";
import { sessionRegistry } from "./context-bar.tsx";
import type { LedgerContext, LedgerScreenProps } from "./index.ts";
import { registrySchema, type RegistryCatalog } from "./registry-catalog.ts";

/** Every section once, in the navigation's order, with its area's name; an area of one section is that section. */
const sections = areas.flatMap(area => {
  const own = subSections(area.id);
  return own.length ? own.map(row => ({ id: row.id, title: row.title, area: area.title })) : [{ id: area.sections[0], title: area.title, area: area.title }];
});

export function ConnectedGoto({ session, call, context, openWith, navigate, newInvoice, onClose, afterChoose }: Pick<LedgerScreenProps, "session" | "call" | "context" | "navigate"> & {
  /** Opens a section with a client or a contract chosen — asking first, as the context bar does, over an unsaved form. */
  openWith(next: LedgerContext, section: LedgerSection): void;
  newInvoice(): void; onClose(): void;
  /** The focus after a choice: the section that opened. */
  afterChoose(): void;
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
    actions: [{ id: "invoice", title: "Новый счёт" }],
    contracts: catalog?.contracts.flatMap(row => row.kind === "contract"
      ? [{ id: row.id, title: row.reference, clientId: row.clientId, client: clients.find(client => client.id === row.clientId)?.title ?? "" }] : []) ?? [],
  });
  const choose = (item: GotoItem) => {
    onClose();
    if (item.kind === "action") return newInvoice();
    if (item.kind === "section") return navigate(item.id as LedgerSection);
    const client = clients.find(row => row.id === (item.kind === "client" ? item.id : item.clientId));
    if (!client) return;
    // As the context bar does: another client starts from the period and the taxpayer; a contract chooses its client.
    const base = { period: context.period, autoChecked: context.autoChecked, business: context.business, client: { id: client.id, label: client.title } };
    openWith(item.kind === "client" ? base : { ...base, contract: { id: item.id, label: item.title } }, item.kind === "client" ? "clients" : "contracts");
  };
  return <GotoDialog items={items} onChoose={choose} onClose={onClose} afterChoose={afterChoose} />;
}
