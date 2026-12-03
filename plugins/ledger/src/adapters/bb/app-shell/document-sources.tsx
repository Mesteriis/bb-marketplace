import { useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import { expenseRouteSchemas as routes, expense } from "../../../core/expenses/contracts.ts";
import { telegramChatId } from "../../../core/expenses/telegram.ts";
import { DocumentSearchContext } from "../../../ui/expense-reconciliation/documents.ts";
import type { LedgerScreenProps } from "./index.ts";
import { Button } from "../../../ui/kit/button.tsx";
import { Field, FieldGrid } from "../../../ui/kit/field.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";

export function DocumentSources({ session, call, children }: Pick<LedgerScreenProps, "session" | "call"> & { children: ReactNode }) {
  const [accounts, setAccounts] = useState<{ id: string; label: string }[]>([]);
  const [telegram, setTelegram] = useState<{ projectId: string; threadId: string; chatId: string; label: string }>();
  const [error, setError] = useState("");
  const [binding, setBinding] = useState(false);
  if (!session.scopes.includes("expenses")) return children;

  return <>
    <details className="ledger-document-sources">
      <summary>Источники поиска оригиналов</summary>
      <form onSubmit={event => {
        event.preventDefault();
        const raw = new FormData(event.currentTarget).get("account");
        const selected = expense.shape.projectId.safeParse(raw);
        if (!selected.success) {
          setError("Проверьте идентификатор аккаунта Mail.");
          return;
        }
        setError("");
        setAccounts([{ id: selected.data, label: selected.data }]);
      }}>
        <FieldGrid>
          <Field label="Идентификатор аккаунта Mail">{control => <input {...control} name="account" required maxLength={256} />}</Field>
        </FieldGrid>
        <div><Button rank="secondary" type="submit">Выбрать Mail</Button></div>
      </form>
      {session.scopes.includes("telegram") && <form onSubmit={async event => {
        event.preventDefault();
        if (binding || telegram) return;
        const data = new FormData(event.currentTarget);
        setError("");
        setBinding(true);
        try {
          const scope = z.object({ projectId: z.string().min(1).max(256), threadId: z.string().min(1).max(256),
            chatId: telegramChatId }).parse(Object.fromEntries(data));
          const { projectId, threadId, chatId } = scope;
          if (await call("telegram.bindThread", { projectId, threadId }) !== true) throw new Error();
          setTelegram({ ...scope, label: `Чат ${chatId}` });
        } catch {
          setError("Не удалось разрешить поиск в указанном треде. Проверьте проект и тред BB.");
        } finally {
          setBinding(false);
        }
      }}>
        <FieldGrid>
          <Field label="Проект BB">{control => <input {...control} name="projectId" required maxLength={256} />}</Field>
          <Field label="Тред BB">{control => <input {...control} name="threadId" required maxLength={256} />}</Field>
          <Field label="Чат Telegram">{control => <input {...control} name="chatId" required />}</Field>
        </FieldGrid>
        <label className="ledger-check"><input type="checkbox" required /> Разрешаю этому треду BB выполнить поиск через Telegram</label>
        <div><Button rank="secondary" type="submit" disabled={binding || !!telegram}>Разрешить поиск в треде</Button></div>
      </form>}
      {error && <Notice tone="error">{error}</Notice>}
      {telegram && <p role="status">Поиск разрешён для выбранного треда BB.</p>}
    </details>
    <DocumentSearchContext.Provider value={{
      mailAccounts: accounts, telegramScopes: telegram ? [telegram] : [],
      start: async input => routes.expense_source_search.output.parse(await call("expense_source_search",
        input.source === "telegram" ? { ...input, projectId: telegram?.projectId } : input)),
      mailAttachments: async input => routes.expense_mail_attachments.output.parse(await call("expense_mail_attachments", input)),
      telegramResult: async input => routes.expense_telegram_search_result.output.parse(await call("expense_telegram_search_result",
        { ...input, projectId: telegram?.projectId })),
    }}>{children}</DocumentSearchContext.Provider>
  </>;
}
