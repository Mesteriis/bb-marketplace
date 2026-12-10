# «Новый счёт» in a side sheet — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** «Новый счёт» of the top bar opens a sheet that drafts, previews and issues an invoice from any screen.

**Architecture:** a pure model (the contracts to choose from, the preview as a document), a stateful sheet that reuses the
form of «Счета», an adapter that calls the RPCs «Счета» already calls. No server change.

**Tech Stack:** TypeScript, React, node:test, the native-workspace browser stand.

**Spec:** `docs/specs/2026-12-10-ui-redesign-invoice-sheet-design.md`.

## Global Constraints

- The sheet calls only `invoices.createDraft`, `updateDraft`, `previewIssue`, `issue`, `series` and registry reads; an issue needs the preview's token and, with warnings, the owner's tick.
- Nothing is issued without the owner's click on «Выпустить счёт»; a failed step leaves the draft as it is and says why.
- `src/ui` free of host code; expected values in tests are literals; synthetic clients only.

## Review Focus

- A second «Предпросмотр» after «Назад» updates the same draft (no second draft).
- A failure of the issue (the token outdated, a check of the server): the message stays in the sheet, nothing is closed.
- Warnings: «Выпустить счёт» is disabled until the tick.
- The sheet closed with a saved draft: the draft is in «Счета»; closed before the first preview: nothing is saved.
- Keyboard: the focus enters the sheet, Tab stays inside, Escape closes, the focus returns; 390 px: the sheet is the whole width.

---

### Task 1: the model

**Files:** create `src/ui/invoice-sheet/model.ts`; test `tests/ui-invoice-sheet/model.test.ts`.

**Produces:** `SheetContract = { clientId, contractId, label, currency }`; `contractOptions(clients, contracts, bindings): SheetContract[]`;
`previewDocument(invoice: InvoiceView, nextReference: string | null): { number, day, rows: { description, quantity, price, sum }[], totals: [string, string][], total }`.

- [ ] Failing tests with literals; implement; run; commit.

### Task 2: the sheet, the adapter, the top bar

**Files:** create `src/ui/invoice-sheet/index.tsx`, `invoice-sheet.css`, `src/adapters/bb/app-shell/invoice-sheet.tsx`; modify
`src/ui/settlements/invoice-form.tsx` (`submitLabel`), `src/adapters/bb/app-shell/workspace.ts`; tests `tests/ui-invoice-sheet/verify.mjs`, `tests/ui-areas/verify.mjs`.

- [ ] Failing browser scenario: from «Обзор» the sheet opens, a contract is chosen, a line of 120 h at 65,00 gives 7 800,00 €,
  «Предпросмотр» shows the document with the number to come, «Назад» and a changed line update the same draft, «Выпустить счёт»
  issues `ACME/2026/1`, «Открыть в „Счетах“» shows it; a second run saves a draft and closes; Escape; 390 px.
- [ ] Implement; run; commit.

### Task 3: Verification

- [ ] Review Focus, each line; one independent review; the full run on the final build.
