import type { ForecastRequest, Source } from "./types.ts";

const legislation = (id: string, boe: string, provision: string): Source => ({
  id, url: `https://www.boe.es/buscar/act.php?id=${boe}`, provision,
});
const rdl: Source = {
  id: "CHANGE26", url: "https://www.boe.es/buscar/doc.php?id=BOE-A-2026-24701", provision: "arts. 2–3",
};
const riva = legislation("RIVA", "BOE-A-1992-28925", "art. 71");
const rirpf = legislation("RIRPF", "BOE-A-2007-6820", "arts. 30, 109–111");
const liva = legislation("LIVA", "BOE-A-1992-28740", "arts. 75, 92–100");
const aeatDebit: Source = {
  id: "DEBIT26",
  url: "https://sede.agenciatributaria.gob.es/Sede/ayuda/calendario-contribuyente/calendario-contribuyente-2026/plazos-presentacion-autoliquidaciones-domiciliacion-bancaria.html",
  provision: "130, 131, 303, 353",
};

const sources: Record<ForecastRequest["rule"], readonly Source[]> = {
  "irpf-direct": [rirpf, legislation("LIRPF", "BOE-A-2006-20764", "art. 101.11"), rdl, aeatDebit],
  "irpf-modules": [rirpf, rdl, aeatDebit],
  "irpf-aeat": [rirpf, rdl],
  "irpf-annual": [legislation("LIRPF", "BOE-A-2006-20764", "art. 96")],
  "vat-general": [liva, riva, aeatDebit],
  "vat-cash": [legislation("LIVA", "BOE-A-1992-28740", "arts. 163 decies–sexiesdecies"), riva, aeatDebit],
  "vat-annual": [liva, riva, rdl],
  "vat-simplified": [legislation("LIVA", "BOE-A-1992-28740", "arts. 122–123"), riva, rdl, aeatDebit],
  "vat-group": [
    legislation("LIVA", "BOE-A-1992-28740", "art. 163 nonies"), riva, aeatDebit,
    {
      id: "AEAT-FORMS",
      url: "https://sede.agenciatributaria.gob.es/Sede/ayuda/manuales-videos-folletos/manuales-practicos/manual-iva-2026/capitulo-08-gestion-iva/autoliquidaciones-iva/modelos.html",
      provision: "322, 353",
    },
  ],
};

export function ruleMetadata(id: ForecastRequest["rule"]) {
  return {
    id,
    version: "ES-common-2026-12-01.2",
    reviewSha: "655c84e35708b393b53fb8809a0d97e61c45312c",
    sources: sources[id].map(source => ({ ...source })),
  };
}
