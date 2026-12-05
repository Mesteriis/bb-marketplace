// The sources a finding may rest on: official publishers only. A source from another domain is dropped; a finding
// without one allowed source is refused by the tool. A publication is identified by its link, never by the agent's
// words: the identifier is read from the URL of the official publisher (BOE-A-2026-24701, BOCG-15-A-1-1, a DOGC
// document, a CELEX number); without one, the canonical link itself is the identity.

export const radarDomains: readonly string[] = [
  "boe.es", "agenciatributaria.gob.es", "seg-social.es", "dogc.gencat.cat", "canalempresa.gencat.cat",
  "infosubvenciones.es", "habitatge.gencat.cat", "eur-lex.europa.eu", "congreso.es",
];

/** A domain the owner may add: lowercase labels, a dot, no scheme, port or path. */
export const domainPattern = /^(?=.{4,100}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/u;

function parsed(value: string) {
  try {
    return new URL(value);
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

/** The link as stored and shown: lowercase host, no fragment, no tracking parameters. */
export function canonicalUrl(value: string) {
  const url = parsed(value);
  if (!url) return value;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/iu.test(key)) url.searchParams.delete(key);
  return url.toString();
}

/** The identifier of a publication read from its official link, or `null`. */
export function publicationOf(value: string): { kind: string; id: string } | null {
  const url = parsed(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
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
  if (within("eur-lex.europa.eu")) {
    const id = /CELEX:([0-9A-Z()]{6,20})/iu.exec(text)?.[1];
    if (id) return { kind: "celex", id: `CELEX:${id.toUpperCase()}` };
  }
  return null;
}

/** One publication: `boe:boe-a-2026-24701`; a page without an identifier — its canonical link. The agent's names of the
 * authority and of the identifier never change it. */
export function fingerprintOf(source: { url: string }) {
  const publication = publicationOf(source.url);
  return publication ? `${publication.kind}:${publication.id.toLowerCase()}` : `url:${canonicalUrl(source.url)}`;
}
