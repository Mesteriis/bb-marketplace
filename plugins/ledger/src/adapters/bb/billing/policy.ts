import type { BillingKey, ContractPolicy } from "../../../core/billing/contracts.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { calendarWindow } from "../../../core/time/calendar.ts";
import type { createRegistryStore } from "../registry/store.ts";

export function contractPolicyFor(
  registry: Pick<ReturnType<typeof createRegistryStore>, "contract" | "contractVersionOn">,
  actor: Actor,
  { contractId, month }: BillingKey,
): ContractPolicy | null {
  const conversion = registry.contract(actor, contractId)?.conversion;
  if (conversion?.kind !== "cbr_surcharge") return null;

  const { through } = calendarWindow("month", `${month}-01`);
  const version = registry.contractVersionOn(actor, contractId, through);
  if (!version) return null;

  return {
    contractId,
    versionId: version.id,
    source: version.source,
    eurSurcharge: conversion.surcharge,
    surchargeSource: conversion.source,
    issuanceChannel: "Makosh Ledger",
  };
}
