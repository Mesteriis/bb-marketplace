# Ledger UI redesign, part 6: «Клиент» — the client's money in «Клиенты»

Source: mockup `06-client.png` («Работа и счета» → «Клиенты»): the clients with the month's sum of each, the chosen
client's invoices and a card with the month's income, the contract, the debt and «Создать счёт». «Клиенты» of Ledger
already has the list and the client's card (requisites, projects, Jira, the settlement account, the balance by the
register). This part adds the money the mockup shows; nothing is counted anew and nothing is written. No server change.

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| C1 | List | each client with the month's sum | «Выставлено в декабре»: the sum of the client's invoices issued in Ledger's month (no drafts, no voided ones), each with the rectifying invoices on its parts, in the invoices' own currency; two currencies stand side by side, never added. No invoice in the month — «—». The projects' count moves into the row's detail |
| C2 | Card, figures | «Доход за месяц», «Долг клиента» | at the top of the client's card: «Выставлено в декабре», «Получено в декабре» (payments and advances of the settlements register, as «Обзор» counts them) and the balance by the register the card already has («Клиент должен» / «Аванс клиента»), moved up from the card's end |
| C3 | Card, actions | «Договор», «Создать счёт» | «Договоры» opens «Договоры» of the client; «Создать счёт» opens the sheet «Новый счёт» with the client's contract chosen (the only one the sheet offers for the client; with several the owner picks — none is chosen for them) |
| C4 | «Счета клиента» | the table: number, date, due, state, sum | the client's five latest invoices, drafts too: number (a draft — «Черновик»), day, state («Ждёт оплаты», «Оплачен частично», «Оплачен», «Аннулирован», «Черновик»; no rest in the register — «нет данных об оплате»), sum; «Все счета клиента» opens «Счета» of the client |
| C5 | «Ставка», «Время», «Срок» | in the card and the table | not here: the rate is dated and lives in «Договоры», the hours in «Время», a payment term is not kept per invoice — no made-up column |

Rights: the figures, the table and «Создать счёт» need the archive right; without it «Клиенты» stays as it is.
Each read stands on its own: a failed one says so in its place and never hides the card's requisites.
RUB and EUR are never added: every sum keeps its currency.
