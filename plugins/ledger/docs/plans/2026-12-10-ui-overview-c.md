# «Обзор» C: the summary alone — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** «Обзор» shows the summary only; the envelopes and the contract's month live in sections of their own.

**Architecture:** two new section ids (`cashflow`, `month`) in the shell's lists; the adapter's screens are split by what
they read — the blocks themselves move verbatim. No server change, no change inside the moved blocks.

**Tech Stack:** TypeScript, React, node:test, the native-workspace browser stand.

**Spec:** `docs/specs/2026-12-10-ui-redesign-overview-design.md`, section C.

## Global Constraints

- The moved blocks keep their markup, texts and reads: a scenario that read them changes only where it opens them.
- No guard is weakened: a scenario keeps every assertion it had.
- Addresses of the existing sections do not change.

## Review Focus

- A saved link `…/ledger/month` and `…/ledger/cashflow` opens the section with its area marked.
- «Обзор» without the archive right: what the session sees instead of the summary.
- The context (client, contract, month) chosen in «Месяц договора» survives a visit to «Обзор» and back.
- A row of «Требует внимания» for a contract's review still opens that contract's review.
- The keyboard order and the focus on a change of the section are as in the shell.

---

### Task 1: the two sections in the shell

**Files:** modify `src/ui/shell/sections.ts`, `src/ui/shell/areas.ts`, `src/ui/theme/icons.ts`; tests `tests/ui-shell/areas.test.ts`.

- [ ] Failing test: 27 sections; `areaOf("cashflow") === "cashflow"`, `areaOf("month") === "work"`; the sub-sections of «Cash Flow»
  are «Бюджет», «Конверты», of «Работа и счета» — «Счета», «Месяц договора», «Клиенты», «Договоры», «Расходы и компенсации», «Закрытие месяца»;
  `overview` and `cashflow` are context-free.
- [ ] Implement; run; commit.

### Task 2: the screens

**Files:** modify `src/adapters/bb/app-shell/screens.tsx`, `cashflow.tsx`, `overview-summary.tsx`, `src/ui/overview/summary.ts`
(`onComposition`), `summary-model.ts` unchanged; tests `tests/ui-overview/summary.test.ts`, `tests/ui-overview-summary/verify.mjs`,
`tests/ui-areas/verify.mjs`, and the scenarios that read the moved blocks (they open `/cashflow` or `/month`).

- [ ] Failing tests: the tree — «Состав суммы» on the first figure reports; the browser — «Обзор» holds the summary and nothing
  of the old blocks, «Состав суммы» opens «Конверты» with the envelopes and «Бюджет месяца», «Месяц договора» holds the
  contract's month, the two addresses open their sections.
- [ ] Implement; re-point the scenarios; run them all; commit.

### Task 3: Verification

- [ ] Review Focus, each line; one independent review; the full run on the final build.
