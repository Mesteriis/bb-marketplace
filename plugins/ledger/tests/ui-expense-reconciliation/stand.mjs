import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { BankReconciliation, Documents, Expenses } from "../../src/ui/expense-reconciliation/index.ts";

function Stand() {
  const [expenses, setExpenses] = useState([]);
  const [originals, setOriginals] = useState([]);
  const [confirmation, setConfirmation] = useState();
  const [operations, setOperations] = useState([]);
  const projectId = "autoname-test";
  const receipt = originals.find(item => item.provenance.kind === "manual");
  const agreed = expenses.find(item => item.id === receipt?.expenseId);
  const compensations = receipt && agreed ? [{
    projectId, expenseId: agreed.id, receiptId: receipt.id, receiptName: receipt.name,
    minor: agreed.minor, currency: agreed.currency, status: confirmation?.receiptId === receipt.id ? confirmation.status : "pending",
  }] : [];
  const data = rows => ({ status: "ready", rows });
  return h("main", null,
    h("button", { type: "button", onClick: async () => setConfirmation(await window.readCompensation()) },
      "Обновить компенсации на стенде"),
    h(Expenses, {
      projectId, expenses: data(expenses), newExpenseId: () => "expense-1",
      compensations: data(compensations),
      confirmCompensation: input => window.confirmCompensation(input),
      saveExpense: async value => {
        const saved = await window.expenseRpc("expense_save", value);
        setExpenses(previous => [...previous.filter(row => row.id !== saved.id), saved]);
        return saved;
      },
    }),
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
