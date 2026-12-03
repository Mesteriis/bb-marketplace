import { createElement as h, useState, type ChangeEvent, type SyntheticEvent } from "react";
import type { z } from "zod";
import type { expenseRouteSchemas, OriginalUpload } from "../../core/expenses/contracts.ts";
import { telegramSearchScope, type TelegramSearchResult } from "../../core/expenses/telegram.ts";
import { dataValue, field, useAction } from "./controls.ts";
import { DateField } from "../kit/date-field.tsx";
import { Button } from "../kit/button.tsx";

type Routes = typeof expenseRouteSchemas;
type SearchInput = z.input<Routes["expense_source_search"]["input"]>;
type SearchResponse = z.output<Routes["expense_source_search"]["output"]>;
type MailAttachments = z.output<Routes["expense_mail_attachments"]["output"]>;
type MailAttachmentQuery = z.input<Routes["expense_mail_attachments"]["input"]>;
type TelegramResultQuery = z.input<Routes["expense_telegram_search_result"]["input"]>;
export type SearchSource = Exclude<OriginalUpload["source"], { kind: "manual" }>;

export interface DocumentSearchProps {
  mailAccounts: readonly { id: string; label: string }[];
  telegramScopes: readonly { threadId: string; chatId: string; forumTopicId?: number; label: string }[];
  /** Runs the authorized expense_source_search route. The route dispatches Telegram searches. */
  start: (input: SearchInput) => Promise<SearchResponse>;
  mailAttachments: (input: MailAttachmentQuery) => Promise<MailAttachments>;
  telegramResult: (input: TelegramResultQuery) => Promise<TelegramSearchResult>;
}

export function DocumentSearch({ search, projectId, disabled, onSelect }: {
  search: DocumentSearchProps;
  projectId: string;
  disabled: boolean;
  onSelect: (source?: SearchSource, label?: string) => void;
}) {
  const { mailAccounts, telegramScopes } = search;
  const [preferredChannel, setChannel] = useState<"mail" | "telegram">();
  const channel = preferredChannel === "mail" && mailAccounts.length ? "mail"
    : preferredChannel === "telegram" && telegramScopes.length ? "telegram"
    : mailAccounts.length ? "mail" : "telegram";
  const [request, setRequest] = useState<SearchInput>();
  const [page, setPage] = useState<SearchResponse>();
  const [telegram, setTelegram] = useState<TelegramSearchResult>();
  const [attachments, setAttachments] = useState<{ query: MailAttachmentQuery; rows: MailAttachments }>();
  const action = useAction();
  const locked = disabled || action.busy;

  function reset() {
    setRequest(undefined);
    setPage(undefined);
    setTelegram(undefined);
    setAttachments(undefined);
    onSelect();
    action.clear();
  }

  function runSearch(makeInput: () => SearchInput) {
    reset();
    void action.run(async () => {
      const input = makeInput();
      const response = await search.start(input);
      setRequest(input);
      setPage(response);
    });
  }

  function readTelegram(requestId: string) {
    setTelegram(undefined);
    onSelect();
    void action.run(async () => setTelegram(await search.telegramResult({ projectId, requestId })));
  }

  const cursor = page?.status === "results" ? page.nextCursor : telegram?.status === "results" ? telegram.next : null;
  if (!mailAccounts.length && !telegramScopes.length) return h("p", null, "Нет разрешённых источников поиска.");

  return h("div", { className: "ledger-source-search", "aria-busy": action.busy },
    h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      runSearch(() => {
        const query = dataValue(form, "query");
        if (channel === "mail") {
          const account = mailAccounts.find(entry => entry.id === dataValue(form, "account"));
          if (!account || !query) throw new Error("Выберите почтовый аккаунт и введите запрос.");
          return { source: "mail", projectId, accountId: account.id, query };
        }
        const scope = telegramScopes[Number(form.get("scope"))];
        if (!scope) throw new Error("Выберите разрешённый чат.");
        const { threadId, chatId, forumTopicId } = scope;
        const input = telegramSearchScope.safeParse({
          source: "telegram", projectId, threadId, chatId, forumTopicId, query,
          dateFrom: dataValue(form, "dateFrom"), dateTo: dataValue(form, "dateTo"),
        });
        if (!input.success) throw new Error("Проверьте запрос и период поиска.");
        return input.data;
      });
    } },
      h("fieldset", { disabled: locked, onChange: reset },
        h("div", { className: "ledger-record-fields" },
          field("Источник поиска", id => h("select", { id,
            value: channel,
            onChange: (event: ChangeEvent<HTMLSelectElement>) => setChannel(event.currentTarget.value === "mail" ? "mail" : "telegram"),
          },
          mailAccounts.length ? h("option", { value: "mail" }, "Mail") : null,
          telegramScopes.length ? h("option", { value: "telegram" }, "Telegram") : null)),
          channel === "mail"
            ? field("Почтовый аккаунт", id => h("select", { id, name: "account", required: true },
              mailAccounts.map(account => h("option", { value: account.id, key: account.id }, account.label))))
            : field("Разрешённый чат", id => h("select", { id, name: "scope", required: true },
              telegramScopes.map((scope, index) => h("option", { value: index, key: index }, scope.label)))),
          field("Запрос", id => h("input", { id, name: "query", required: true, maxLength: channel === "mail" ? 480 : 128 })),
          channel === "telegram" && field("Дата с", id => h(DateField, { id, name: "dateFrom", required: true })),
          channel === "telegram" && field("Дата по", id => h(DateField, { id, name: "dateTo", required: true }))),
        h(Button, { rank: "secondary", type: "submit" }, "Найти документы"))),
    action.busy && h("p", { role: "status" }, "Выполняется запрос…"),
    action.feedback,
    page?.status === "results" && h("div", { className: "ledger-search-results" },
      page.messages.length === 0 && h("p", null, "На этой странице писем нет."),
      ...page.messages.map(message => h(Button, { rank: "secondary",
        type: "button", disabled: locked, key: JSON.stringify([message.accountId, message.id]),
        onClick: () => {
          onSelect();
          setAttachments(undefined);
          const query = { projectId, accountId: message.accountId, messageId: message.id };
          void action.run(async () => setAttachments({ query, rows: await search.mailAttachments(query) }));
        },
      }, [message.subject || "Письмо без темы", message.date].filter(Boolean).join(" · ")))),
    attachments && h("div", { className: "ledger-search-results" },
      attachments.rows.length === 0 && h("p", null, "В письме нет вложений."),
      ...attachments.rows.map(entry => {
        const label = `${entry.name || "Вложение"} · ${entry.size} Б`;
        const { accountId, messageId } = attachments.query;
        return h(Button, { rank: "secondary",
          type: "button", key: entry.index, disabled: locked,
          onClick: () => onSelect({ kind: "mail", accountId, messageId, attachmentIndex: entry.index }, label),
        }, label);
      })),
    page?.status === "telegram_pending" && h("div", { className: "ledger-search-results" },
      h("p", { role: telegram?.status === "unavailable" ? "alert" : "status" },
        telegram?.status === "unavailable" ? "Результат Telegram недоступен. Повторите поиск."
          : telegram?.status === "results" ? "Результаты из разрешённой ветки Telegram."
            : "Поиск передан в разрешённую ветку Telegram."),
      (!telegram || telegram.status === "pending") && h(Button, { rank: "secondary",
        type: "button", disabled: locked, onClick: () => readTelegram(page.requestId),
      }, "Проверить результаты Telegram"),
      telegram?.status === "results" && (telegram.messages.length
        ? telegram.messages.map(message => h(Button, { rank: "secondary",
          type: "button", disabled: locked, key: message.id,
          onClick: () => onSelect({ kind: "telegram", chatId: telegram.chatId, messageId: message.id }, `Сообщение ${message.id}`),
        }, `Сообщение ${message.id}`))
        : h("p", null, "На этой странице сообщений нет."))),
    cursor && request && h(Button, { rank: "secondary",
      type: "button", disabled: locked, onClick: () => runSearch(() => ({ ...request, cursor })),
    }, "Следующая страница"));
}
