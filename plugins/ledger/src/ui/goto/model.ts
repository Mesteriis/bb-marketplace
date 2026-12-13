// «Перейти» (docs/specs/2026-12-13-ui-goto-design.md): a section, an action, a client or a contract by the first letters.

export type GotoKind = "action" | "section" | "client" | "contract";
export interface GotoItem { kind: GotoKind; id: string; title: string; hint: string; clientId?: string; search: string }

const limit = 12;
const latin = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const cyrillic = "йцукенгшщзхъфывапролджэячсмитьбюё";
/** Lower case, ё as е: what the owner types and what is listed compare as one. */
const plain = (text: string) => text.toLocaleLowerCase("ru").replaceAll("ё", "е").trim();
/** A query typed with the Latin layout on, read as the Russian keys it was meant for. */
const russianKeys = (text: string) => [...text].map(char => { const at = latin.indexOf(char); return at < 0 ? char : cyrillic[at]; }).join("");

export function gotoItems(source: {
  sections: readonly { id: string; title: string; area: string }[];
  actions: readonly { id: string; title: string }[];
  clients: readonly { id: string; title: string }[];
  contracts: readonly { id: string; title: string; clientId: string; client: string }[];
}): GotoItem[] {
  return [
    ...source.actions.map(row => ({ kind: "action" as const, id: row.id, title: row.title, hint: "Действие", search: "" })),
    ...source.sections.map(row => ({ kind: "section" as const, id: row.id, title: row.title, hint: row.area, search: "" })),
    ...source.clients.map(row => ({ kind: "client" as const, id: row.id, title: row.title, hint: "Клиент", search: "" })),
    // A contract is found by its client's name too.
    ...source.contracts.map(row => ({ kind: "contract" as const, id: row.id, title: row.title, hint: `Договор · ${row.client}`, clientId: row.clientId, search: row.client })),
  ];
}

/** 0 — the title starts with the query, 1 — a word of it does, 2 — the title holds it, 3 — the client's name does. */
function rank(item: GotoItem, query: string): number | null {
  const title = plain(item.title);
  if (title.startsWith(query)) return 0;
  if (title.split(/[\s·«»"().,-]+/u).some(word => word.startsWith(query))) return 1;
  if (title.includes(query)) return 2;
  return item.search && plain(item.search).includes(query) ? 3 : null;
}

/** Without a query: the actions and the sections. With one: the best first, the list's own order within a rank. */
export function matchGoto(items: readonly GotoItem[], typed: string): GotoItem[] {
  const query = plain(typed);
  if (!query) return items.filter(item => item.kind === "action" || item.kind === "section").slice(0, limit);
  const scored = (text: string) => items.flatMap((item, index) => { const at = rank(item, text); return at === null ? [] : [{ item, at, index }]; });
  let found = scored(query);
  if (!found.length) found = scored(plain(russianKeys(query)));
  return found.sort((a, b) => a.at - b.at || a.index - b.index).slice(0, limit).map(row => row.item);
}

/**
 * ⌘K opens the list wherever the focus is in Ledger; Ctrl+K too, except in a field (there it is the system's «delete
 * to the end of the line»); «/» — unless the owner is typing.
 */
export function gotoKey(press: { key: string; meta: boolean; ctrl: boolean; alt: boolean; typing: boolean }): boolean {
  if (press.alt || (press.ctrl && !press.meta && press.typing)) return false;
  if (press.meta || press.ctrl) return ["k", "K", "л", "Л"].includes(press.key);
  return press.key === "/" && !press.typing;
}
