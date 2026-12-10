# «Обзор» B: «Требует внимания» and «Счета и поступления» — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** the summary of «Обзор» gets the prototype's two cards: what waits for the owner and the clients' invoices.

**Architecture:** pure models and state-free `createElement` components in `src/ui/overview`; the adapter makes the
reads (all exist) and hands the cards to the summary as nodes. No server change.

**Tech Stack:** TypeScript, zod, React `createElement`, node:test, the native-workspace browser stand.

**Spec:** `docs/specs/2026-12-10-ui-redesign-overview-design.md`, section B.

## Global Constraints

- Reads only; no new RPC; Spain and Russia are not added (the invoices card shows each currency apart).
- «нет данных» is never zero; a failed source says so in its own row.
- `src/ui` free of host code; expected values in tests are literals; text sizes on the scale `[11, 12, 13, 15, 20, 22, 27, 33]`.

## Review Focus

- A source that fails (no right, an error): its row says so, the other rows and the total still show.
- Nothing to do anywhere: «Всё разобрано.», no tag with a zero.
- An invoice in another currency: its own sum and currency, never added to the euros of «Получено».
- A voided invoice and a partly paid one: their states, not «Ждёт оплаты».
- 390 px: the invoices table does not widen the page.

---

### Task 1: «Требует внимания»

**Files:** create `src/ui/overview/attention-model.ts`, `src/ui/overview/attention.ts`; tests `tests/ui-overview/attention.test.ts`.

**Produces:** `type AttentionId = "zenmoney" | "transfers" | "periods" | "dry" | "reviews" | "deadlines" | "radar"`;
`attentionRows(sources: readonly { id: AttentionId; data: Resource<number> }[]): { rows: AttentionRow[]; total: number; loading: boolean }`
(`AttentionRow = { id, title, detail, count: number | null, failed: boolean }`); `tasksText(total): string` («1 задача», «3 задачи», «7 задач»);
`Attention({ sources, onOpen(id) })`.

- [ ] Failing tests: rows only for counts above zero, in the spec's order, with the spec's titles; a failed source — a row
  without a count; the total and its plural; nothing to do; still loading; the card's tree (h2, the tag, buttons that report their id).
- [ ] Implement; run; commit.

### Task 2: «Счета и поступления»

**Files:** create `src/ui/overview/invoices-model.ts`, `src/ui/overview/invoices-card.ts`; tests `tests/ui-overview/invoices.test.ts`.

**Produces:** `invoiceRows(items: readonly { invoice: InvoiceView; restMinor: string | null }[], clients: ReadonlyMap<string, string>): InvoiceRow[]`
(`InvoiceRow = { id, title, reference, day, state: { text, tone }, sum }`); `latestInvoices(list, limit = 3)`;
`receivedLine(paid: readonly { currency: string; minor: string }[], month: string): { label, value, other }`;
`InvoicesCard({ data: Resource<{ rows, received, expected }>, onAll() })`.

- [ ] Failing tests: the five states by literal rests; drafts left out, the latest three by day then number; «Получено в
  декабре» in euros with roubles beside; the card's tree (two figures, a table with a caption, «Все счета»).
- [ ] Implement; run; commit.

### Task 3: the layout, the adapter, the browser

**Files:** modify `src/ui/overview/summary.ts` (`attention`, `invoices` nodes; the two rows), `summary.css`,
`src/adapters/bb/app-shell/overview-summary.tsx`, `cashflow.tsx`; tests `tests/ui-overview/summary.test.ts`, `tests/ui-overview-summary/verify.mjs`.

- [ ] Failing browser scenario: a seeded client with a paid and an unpaid invoice and a suggested transfer — the two cards
  with literal values, a row opens its section, «Все счета» opens «Счета», the grids `1.9 / 1` and `1.35 / 1` at 1440,
  no horizontal scroll at 1163 and 390 in both themes; «Россия» hides the invoices card.
- [ ] Implement; run; commit.

### Task 4: Verification

- [ ] Review Focus, each line; one independent review; the full run on the final build.
