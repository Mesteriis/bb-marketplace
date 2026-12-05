// The sources a finding may rest on: official publishers only. A source from another domain is dropped; a finding
// without one allowed source is refused by the tool. Adding a domain by the owner comes in R3.

export const radarDomains: readonly string[] = [
  "boe.es", "agenciatributaria.gob.es", "seg-social.es", "dogc.gencat.cat", "canalempresa.gencat.cat",
  "infosubvenciones.es", "habitatge.gencat.cat", "eur-lex.europa.eu", "congreso.es",
];

/** https, and the host is a listed domain or its subdomain. */
export function allowedSourceUrl(value: string, domains: readonly string[]) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

/** One publication of one authority: `boe:boe-a-2026-24701`. */
export const fingerprintOf = (source: { authority: string; publicationId: string }) =>
  `${source.authority.trim().toLowerCase()}:${source.publicationId.trim().toLowerCase()}`;
