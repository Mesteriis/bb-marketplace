import { z } from "zod";
import { registryRecord } from "../../../core/registry/model.ts";

/** `workspace.registry`: the records the screens and the context bar choose from. */
export const registrySchema = z.object({
  timeZone: z.string(), businesses: z.array(registryRecord), clients: z.array(registryRecord), contracts: z.array(registryRecord),
  projects: z.array(registryRecord),
  /** The archive name Ledger issues invoices under (the server already sends it). */
  archive: z.string().optional(),
});

export type RegistryCatalog = z.output<typeof registrySchema>;
