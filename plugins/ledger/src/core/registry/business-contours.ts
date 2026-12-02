import type { RegistryRecord, Settlement } from "./model.ts";

export function businessContours(records: readonly RegistryRecord[]) {
  const clients = new Map<string, string>();
  const contracts = new Map<string, string>();
  for (const record of records) {
    if (record.kind === "client") clients.set(record.id, record.businessId);
    if (record.kind === "contract") contracts.set(record.id, record.clientId);
  }
  const contours = new Map<string, Set<Settlement["contour"]>>();
  for (const record of records) {
    if (record.kind !== "settlement" || contracts.get(record.contractId) !== record.clientId) continue;
    const businessId = clients.get(record.clientId);
    if (businessId === undefined) continue;
    const assigned = contours.get(businessId) ?? new Set<Settlement["contour"]>();
    assigned.add(record.contour);
    contours.set(businessId, assigned);
  }
  return contours;
}

/** The accounting time zone applies only to a business with an autónomo contour; the server reads it the same way. */
export function businessUsesTimeZone(records: readonly RegistryRecord[], businessId: string) {
  return businessContours(records).get(businessId)?.has("autonomo") ?? false;
}
