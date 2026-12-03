import type { RegistryRecord, Settlement } from "../registry/model.ts";

/** The registry lists the context bar reads (`workspace.registry`). */
export interface TaxpayerRegistry {
  businesses: readonly RegistryRecord[];
  clients: readonly RegistryRecord[];
  contracts: readonly RegistryRecord[];
  projects: readonly RegistryRecord[];
}
type Settlements = ReadonlyMap<string, Settlement | null>;

function autonomoClients(registry: TaxpayerRegistry, settlements: Settlements, businessId: string) {
  const own = new Set(registry.clients.flatMap(row => row.kind === "client" && row.businessId === businessId ? [row.id] : []));
  return registry.contracts.flatMap(row => {
    const binding = row.kind === "contract" ? settlements.get(row.id) : undefined;
    return row.kind === "contract" && own.has(row.clientId) && binding?.contour === "autonomo" ? [{ clientId: row.clientId, binding }] : [];
  });
}

/**
 * Reporting (tax planning, the quarterly package, the AEAT archive) belongs to a business, the taxpayer. Every business
 * is a choice; the only business with autónomo contracts, or the only business at all, is chosen by itself.
 */
export function taxpayerChoices(registry: TaxpayerRegistry, settlements: Settlements) {
  const options = registry.businesses.flatMap(row => row.kind === "business" ? [{ id: row.id, label: row.name }] : []);
  const autonomo = options.filter(option => autonomoClients(registry, settlements, option.id).length > 0);
  const auto = autonomo.length === 1 ? autonomo[0].id : options.length === 1 ? options[0].id : undefined;
  return { options, auto };
}

/**
 * The `workspace.reporting` input for a business: one of its autónomo contracts (euros first), since the server answers
 * for a taxpayer with settlements only through such a contract; a business without them gets none.
 */
export function reportingSelection(registry: TaxpayerRegistry, settlements: Settlements, businessId: string): { clientId: string; contractId: string } | undefined {
  const contracts = autonomoClients(registry, settlements, businessId);
  const chosen = contracts.find(row => row.binding.currency === "EUR") ?? contracts[0];
  return chosen && { clientId: chosen.clientId, contractId: chosen.binding.contractId };
}

// Spanish reporting is kept in euros: the quarterly package accepted only an EUR autónomo contract.
function euroClients(registry: TaxpayerRegistry, settlements: Settlements, businessId: string) {
  return autonomoClients(registry, settlements, businessId).filter(row => row.binding.currency === "EUR");
}

/**
 * Projects of the business's autónomo clients in euros, named with their client, with the settlement accounts of the
 * client's euro contracts: the quarterly package is issued for one project and at most one of those accounts.
 */
export function taxpayerProjects(registry: TaxpayerRegistry, settlements: Settlements, businessId: string) {
  const clients = euroClients(registry, settlements, businessId);
  return registry.projects.flatMap(row => {
    if (row.kind !== "project" || !clients.some(item => item.clientId === row.clientId)) return [];
    const client = registry.clients.find(item => item.kind === "client" && item.id === row.clientId);
    const accounts = [...new Set(clients.filter(item => item.clientId === row.clientId).map(item => item.binding.accountId))];
    return [{ id: row.id, label: client?.kind === "client" ? `${row.name} · ${client.name}` : row.name, accounts }];
  });
}
