// The sources a finding may rest on: official publishers only. A source from another domain, or a link that does not
// read, is dropped; a finding without one allowed source is refused by the tool. A publication is identified by its
// link, never by the agent's words: the identifier of the change is read from the URL of the official publisher
// (BOE-A-2026-24701 of the Diario, BOCG-15-A-1-1, a DOGC document, a BDNS call, a CELEX number); a page without one is identified by
// its normalized link. The consolidated text of a law (`buscar/act.php`) is the law being changed, not a publication
// of the change: it may stand beside one as «what changes», but never identifies a finding.

export const radarDomains: readonly string[] = [
  "boe.es", "agenciatributaria.gob.es", "seg-social.es", "dogc.gencat.cat", "canalempresa.gencat.cat",
  "infosubvenciones.es", "habitatge.gencat.cat", "eur-lex.europa.eu", "congreso.es",
  // R2, opportunities: scholarships (AGAUR, universities, the ministry), Generalitat filings and regional deductions,
  // employment and self-employment programmes, the SME support portal.
  "agaur.gencat.cat", "universitats.gencat.cat", "educacionfpydeportes.gob.es", "becaseducacion.gob.es", "tramits.gencat.cat",
  "atc.gencat.cat", "sepe.es", "ipyme.org",
];

/** A domain the owner may add: lowercase labels, a dot, no scheme, port or path. */
export const domainPattern = /^(?=.{4,100}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/u;

function parsed(value: string) {
  try {
    const url = new URL(value);
    // A link whose path or query does not decode is not a page anyone can open.
    decodeURIComponent(`${url.pathname}${url.search}`);
    return url;
  } catch {
    return null;
  }
}

/** https on the standard port, no credentials, and the host is a listed domain or its subdomain. */
export function allowedSourceUrl(value: string, domains: readonly string[]) {
  const url = parsed(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port !== "") return false;
  const host = url.hostname.toLowerCase();
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

/** The link as stored and shown: lowercase host, no fragment, no tracking parameters, parameters in order. */
export function canonicalUrl(value: string) {
  const url = parsed(value);
  if (!url) return value;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/iu.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.toString();
}

/** The same page whatever the address: also without `www.` and without a closing slash. */
function identityUrl(value: string) {
  const url = new URL(canonicalUrl(value));
  url.hostname = url.hostname.replace(/^www\./u, "");
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/u, "");
  return url.toString();
}

/** The consolidated text of a law: the law being changed, not a publication of a change. */
export function consolidatedText(value: string) {
  const url = parsed(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return (host === "boe.es" || host.endsWith(".boe.es")) && (/\/buscar\/act\.php$/iu.test(url.pathname) || /\/eli\/.*\/con(\/|$)/iu.test(url.pathname));
}

/** The identifier of a publication read from its official link, or `null`. */
export function publicationOf(value: string): { kind: string; id: string } | null {
  const url = parsed(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (consolidatedText(value)) return null;
  const text = decodeURIComponent(`${url.pathname}?${url.search}`);
  const within = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (within("boe.es")) {
    const id = /\bBOE-[A-Z]-\d{4}-\d{1,6}\b/iu.exec(text)?.[0];
    if (id) return { kind: "boe", id: id.toUpperCase() };
  }
  if (within("congreso.es")) {
    const id = /\bBOCG-\d{1,2}-[A-Z]-\d{1,4}(?:-\d{1,3})?\b/iu.exec(text)?.[0];
    if (id) return { kind: "bocg", id: id.toUpperCase() };
  }
  if (within("dogc.gencat.cat") || within("portaldogc.gencat.cat")) {
    const id = /documentId=(\d{3,10})/iu.exec(url.search)?.[1];
    if (id) return { kind: "dogc", id: `DOGC-${id}` };
  }
  if (within("infosubvenciones.es")) {
    const id = /\/convocatorias?\/(\d{3,10})(?:\/|$)/iu.exec(url.pathname)?.[1];
    if (id) return { kind: "bdns", id: `BDNS-${id}` };
  }
  if (within("eur-lex.europa.eu")) {
    const id = /CELEX:([0-9A-Z()]{6,20})/iu.exec(text)?.[1];
    if (id) return { kind: "celex", id: `CELEX:${id.toUpperCase()}` };
  }
  return null;
}

/** One publication: `boe:boe-a-2026-24701`; a page without an identifier — its normalized link; `null` — the consolidated
 * text of a law or a link that does not read: no identity. The agent's names of the authority and of the identifier
 * never change it. */
export function fingerprintOf(source: { url: string }): string | null {
  if (!parsed(source.url) || consolidatedText(source.url)) return null;
  const publication = publicationOf(source.url);
  return publication ? `${publication.kind}:${publication.id.toLowerCase()}` : `url:${identityUrl(source.url)}`;
}
