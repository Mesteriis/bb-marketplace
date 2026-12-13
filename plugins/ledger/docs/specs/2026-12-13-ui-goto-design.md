# Ledger UI: «Перейти» — a section, an action, a client or a contract by the first letters

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the fifth. Ledger has 29 sections in eight areas; a client or a contract is chosen in the context bar of the
sections that have one. Getting somewhere is two or three clicks and knowing where it lives.

## The screen

- «Перейти ⌘K» in the top bar, beside «Новый счёт»; ⌘K (also «л» in the Russian layout) while the focus is in Ledger,
  Ctrl+K too except in a field (there it is the system's «delete to the end of the line»); «/» while the owner is not typing. The keys are heard on Ledger's own root: Ledger shares its document with
  BB, and with the focus on BB's controls the keys stay BB's.
- A modal list (`dialog`) with a field (`combobox`) and the rows (`listbox`): without a query — the action «Новый счёт» and every section in the navigation's order with its area; with one — the sections, the actions,
  the clients and the contracts that match, at most twelve. The arrows move, Enter opens, Escape and a click outside
  close; closed without a choice the focus goes back where it was, after a choice it is on the section that opened.
  ⌘K pressed while the list is open stays in it.
- Matching: a title that starts with the query first, then a word of it, then a title that holds it, then a contract
  whose client's name holds it. ё and е are one letter; a query typed with the Latin layout on is read as the Russian
  keys it was meant for («`» is «ё»).
- A client opens «Клиенты» with the client chosen, as the context bar chooses it; a contract opens «Договоры» with its
  client and the contract chosen. Over an unsaved registry form it asks first, as the context bar does («Несохранённые
  изменения»).
- The clients and contracts come from the session's registry read the context bar already makes; without the registry
  right only the sections and the actions are listed.

## Not done

- No search inside the data (operations, invoices by number): the list goes to places.
- Whether BB itself takes ⌘K before Ledger hears it is checked live; «/» and the button work either way.

## Checks

- `tests/ui-goto/model.test.ts` — the list without a query, the ranks, ё, the Latin layout, clients and contracts, the
  limit, the keys.
- `tests/ui-goto/verify.mjs` — the stand: the button, the Latin layout, the arrows and Enter, ⌘K, a contract by its
  client, Escape and the focus, «/», nothing found, keys with the focus outside Ledger; 1440 and 390 px.
