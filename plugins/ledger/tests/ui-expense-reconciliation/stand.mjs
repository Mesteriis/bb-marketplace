import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { LedgerOperationScreen } from "../../src/adapters/bb/operation-screens/index.ts";
import "../../src/ui/theme/theme.css";
import { BankReconciliation, Documents } from "../../src/ui/expense-reconciliation/index.ts";

const session = { scopes: ["expenses"], expiresAt: Date.now() + 600_000 };
const client = { getSession: () => session, subscribe: () => () => {}, call: (...args) => window.expenseRpc(...args) };

const ledger = {
  projects: [{ id: "autoname-test", name: "Autoname" }, { id: "second-test", name: "Второй проект" }],
  clients: [{ id: "client-k", name: "Клиент К" }], clientNames: [{ id: "client-k", name: "Клиент К" }, { id: "client-m", name: "Клиент М" }],
  generalAllowed: true, defaultClientId: "client-k",
  initialTab: "autoname-test", today: "2026-12-03",
};

function Stand() {
  return h("main", { className: "ledger-theme" },
    h(LedgerOperationScreen, { client, screen: "expenses", month: "2026-11", ledger }),
    h(ProjectFixture));
}

function ProjectFixture() {
  const [expenses, setExpenses] = useState([]);
  const [originals, setOriginals] = useState([]);
  const [operations, setOperations] = useState([]);
  const projectId = "autoname-test";
  const data = rows => ({ status: "ready", rows });
  return h("section", { className: "project-fixture" },
    h("button", { type: "button", onClick: async () => setExpenses(await window.expenseRpc("expense_list", { projectId })) },
      "Обновить расходы на стенде"),
    h(Documents, {
      projectId, expenses: data(expenses), originals: data(originals),
      uploadOriginal: async value => {
        const original = await window.expenseRpc("expense_original_upload", value);
        setOriginals(previous => [...previous, original]);
        return original;
      },
      openOriginal: ({ id }) => window.openOriginal(id),
      search: {
        mailAccounts: [{ id: "test-mail", label: "Тестовая почта" }],
        telegramScopes: [{ label: "Тестовый чат", threadId: "test-thread", chatId: "-123" }],
        start: input => window.expenseRpc("expense_source_search", input),
        mailAttachments: input => window.expenseRpc("expense_mail_attachments", input),
        telegramResult: input => window.expenseRpc("expense_telegram_search_result", input),
      },
    }),
    h(BankReconciliation, {
      accounts: ["test-bank"], month: "2026-11",
      invoices: data([{ archive: "test", year: 2026, number: 1, currency: "EUR", minor: "5000", label: "Тестовый счёт" }]),
      operations: data(operations),
      loadOperations: async account => setOperations(await window.bank("unmatched", account)),
      previewImport: (account, csv) => window.bank("previewImport", account, csv),
      applyImport: async (account, csv, token) => {
        const result = await window.bank("applyImport", account, csv, token);
        setOperations(await window.bank("unmatched", account));
        return result;
      },
      propose: (...args) => window.bank("propose", ...args),
      confirm: async (...args) => {
        const result = await window.bank("confirm", ...args);
        setOperations(await window.bank("unmatched", args[0].account));
        return result;
      },
    }),
  );
}

createRoot(document.querySelector("#root")).render(h(Stand));
