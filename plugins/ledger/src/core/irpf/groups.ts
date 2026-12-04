// The groups of the simplified depreciation table (Orden of 27 March 1998), apart so both the assets and the escaso
// valor versions read them.
import { z } from "zod";

/** The groups of the simplified table that an autónomo's activity uses (1–6; livestock and crops are left out). */
export const assetGroups = {
  buildings: { number: 1, label: "Edificios y otras construcciones", ratePercent: 3, maxYears: 68 },
  furniture: { number: 2, label: "Instalaciones, mobiliario, enseres y resto del inmovilizado material", ratePercent: 10, maxYears: 20 },
  machinery: { number: 3, label: "Maquinaria", ratePercent: 12, maxYears: 18 },
  transport: { number: 4, label: "Elementos de transporte", ratePercent: 16, maxYears: 14 },
  information: { number: 5, label: "Equipos para tratamiento de la información y sistemas y programas informáticos", ratePercent: 26, maxYears: 10 },
  tools: { number: 6, label: "Útiles y herramientas", ratePercent: 30, maxYears: 8 },
} as const;
export const assetGroup = z.enum(["buildings", "furniture", "machinery", "transport", "information", "tools"]);
export type AssetGroup = z.output<typeof assetGroup>;
