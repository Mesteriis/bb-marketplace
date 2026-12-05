// The sources a finding may rest on: official publishers only. A source from another domain, or a link that does not
// read, is dropped; a finding without one allowed source is refused by the tool. A publication is identified by its
// link, never by the agent's words: the identifier of the change is read from the URL of the official publisher
// (BOE-A-2026-24701 of the Diario, BOCG-15-A-1-1, a DOGC document, a BDNS call, a CELEX number); a page without one is identified by
// its normalized link. The consolidated text of a law (`buscar/act.php`) is the law being changed, not a publication
// of the change: it may stand beside one as «what changes», but never identifies a finding.

/** The official publishers the radar trusts, each with why; the owner cannot remove them. */
export const builtinDomains: readonly { domain: string; reason: string }[] = [
  { domain: "boe.es", reason: "BOE — государственные законы, приказы и bases программ; публикации с идентификатором BOE-A-…" },
  { domain: "agenciatributaria.gob.es", reason: "AEAT — налоговое агентство: модели, сроки, разъяснения по IRPF и IVA" },
  { domain: "seg-social.es", reason: "Seguridad Social — взносы RETA, tarifa plana, льготы по взносам" },
  { domain: "dogc.gencat.cat", reason: "DOGC — официальный вестник Каталонии: законы, bases и convocatorias Generalitat" },
  { domain: "canalempresa.gencat.cat", reason: "Canal Empresa Generalitat — процедуры и помощь для autónomos и компаний" },
  { domain: "infosubvenciones.es", reason: "BDNS — государственная база субсидий: convocatorias с идентификатором" },
  { domain: "habitatge.gencat.cat", reason: "Agència de l'Habitatge — помощь на аренду и жильё в Каталонии" },
  { domain: "eur-lex.europa.eu", reason: "EUR-Lex — право ЕС, директивы и регламенты по номеру CELEX" },
  { domain: "congreso.es", reason: "Конгресс — BOCG, законопроекты до публикации в BOE" },
  // R2, opportunities: scholarships (AGAUR, universities, the ministry), Generalitat filings and regional deductions,
  // employment and self-employment programmes, the SME support portal.
  { domain: "agaur.gencat.cat", reason: "AGAUR — стипендии и гранты для студентов вузов Каталонии, их bases и convocatorias" },
  { domain: "universitats.gencat.cat", reason: "Секретариат университетов Каталонии — цены, скидки на обучение, стипендии вузов" },
  { domain: "educacionfpydeportes.gob.es", reason: "Министерство образования — государственная beca general, пороги дохода и сроки" },
  { domain: "becaseducacion.gob.es", reason: "Подача государственной beca general министерства образования" },
  { domain: "tramits.gencat.cat", reason: "Портал подачи Generalitat — страница и сроки процедуры" },
  { domain: "atc.gencat.cat", reason: "Налоговое агентство Каталонии — автономные вычеты IRPF" },
  { domain: "sepe.es", reason: "SEPE — программы занятости и поддержки самозанятых, capitalización" },
  { domain: "ipyme.org", reason: "Портал для pymes и autónomos — реестр программ поддержки и цифровизации" },
];
export const radarDomains: readonly string[] = builtinDomains.map(row => row.domain);

/** A domain the owner may add: lowercase labels (punycode for IDN), a dot, no scheme, port or path; never localhost. */
export const domainPattern = /^(?=.{4,100}$)(?!(?:.*\.)?localhost$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{1,59})$/u;
export const maxOwnerDomains = 20;

const within = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** Suffixes under which anyone registers a site: allowing one would let in every site under it. */
const publicSuffixes = ["gob.es", "com.es", "org.es", "nom.es", "edu.es", "co.uk", "org.uk", "gov.uk", "github.io", "gitlab.io", "pages.dev", "web.app",
  "blogspot.com", "cat"];
/** Second-level labels that are a public suffix under a country code («com.es», «co.uk»). */
const genericLabels = ["com", "org", "net", "gob", "gov", "edu", "nom", "co", "ac", "int", "mil"];

/** The name is a public suffix itself, not an organisation's domain. */
export function publicSuffix(host: string) {
  const labels = host.split(".");
  return publicSuffixes.includes(host) || labels.length < 2 || (labels.length === 2 && genericLabels.includes(labels[0]));
}

/** The owner's typed domain read as one allowed name, or why not. IDN becomes punycode, the case and a final dot go. */
export function readOwnerDomain(input: string, owned: readonly string[]): { ok: true; domain: string } | { ok: false; error: string } {
  const text = input.trim();
  const refuse = (error: string) => ({ ok: false as const, error });
  if (!text) return refuse("Введите имя домена.");
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) return refuse("Только имя домена, без схемы (https://).");
  if (text.includes("@")) return refuse("Только имя домена, без имени пользователя.");
  if (/^\[|^[0-9a-f:]*:[0-9a-f:]*:/iu.test(text)) return refuse("IP-адрес нельзя: только имя домена.");
  if (/[/?#\\]/u.test(text)) return refuse("Только имя домена, без пути и параметров.");
  if (text.includes(":")) return refuse("Только имя домена, без порта.");
  let host: string;
  try {
    host = new URL(`https://${text.replace(/\.$/u, "")}`).hostname.toLowerCase();
  } catch {
    return refuse("Некорректное имя домена: нужны метки через точку, например gencat.cat.");
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/u.test(host) || host.startsWith("[")) return refuse("IP-адрес нельзя: только имя домена.");
  if (within(host, "localhost")) return refuse("localhost нельзя: только публичный домен.");
  if (!domainPattern.test(host)) return refuse("Некорректное имя домена: нужны метки через точку, например gencat.cat.");
  if (publicSuffix(host)) return refuse(`Это общий суффикс (${host}): так разрешились бы все сайты под ним. Укажите домен организации.`);
  const builtin = radarDomains.find(domain => within(host, domain));
  if (builtin) return refuse(builtin === host ? `Уже разрешён: встроенный домен ${host}.` : `Уже разрешён: входит во встроенный домен ${builtin}.`);
  if (owned.includes(host)) return refuse("Уже добавлен.");
  if (owned.length >= maxOwnerDomains) return refuse(`Не больше ${maxOwnerDomains} своих доменов.`);
  return { ok: true, domain: host };
}

/** The owner's stored domains that still pass the check, each once: settings stored before a stricter check keep the rest. */
export function keptOwnerDomains(stored: readonly unknown[]) {
  return stored.reduce<string[]>((kept, item) => {
    if (typeof item !== "string") return kept;
    const read = readOwnerDomain(item, kept);
    return read.ok && read.domain === item ? [...kept, item] : kept;
  }, []).slice(0, maxOwnerDomains);
}

/** The addresses a domain lets in: itself and its subdomains, https on the standard port. */
export const domainPreview = (domain: string) => [`https://${domain}/…`, `https://<поддомен>.${domain}/…`];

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
