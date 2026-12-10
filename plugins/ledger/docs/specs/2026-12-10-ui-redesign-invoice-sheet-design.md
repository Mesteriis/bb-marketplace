# Ledger UI redesign, part 5: «Новый счёт» — the editor and the preview in a side sheet

Source: mockups `04-invoice-editor.png` and `05-invoice-preview.png`. In the prototype «Новый счёт» of the top bar opens a
side sheet from any screen: the fields, «Предпросмотр», then «Назад», «Сохранить черновик» or «Выпустить». In Ledger these
steps exist in «Счета» of a chosen contract (`invoices.createDraft`, `updateDraft`, `previewIssue`, `issue`); this part
puts them into the sheet. No server change and no new rule: the same form, the same checks, the same confirmation of the issue.

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| I1 | Opening | «Новый счёт» of the top bar | a modal sheet at the right edge (the whole width on a phone); Escape and «Закрыть» close it, the focus returns to the button. A session that may not issue invoices is led to «Счета», as before |
| I2 | Contract | «Клиент / договор» | the contracts of the autónomo contour with a settlement currency: «Клиент · договор · EUR»; the context's contract is chosen at opening |
| I3 | Fields | date, currency, description, quantity, price, IVA, total | the form «Счета» already has (lines with quantity and unit price, IVA by the client's type, the operation's date, the period, a note); its submit reads «Предпросмотр» |
| I4 | «Из расчёта» | a second mode | not in the sheet: an invoice of a closed month is made in «Счета» — one line says so and leads there |
| I5 | Preview | the document, «Назад», «Сохранить черновик», «Выпустить» | «Предпросмотр» saves the draft (Ledger previews a saved draft) and shows it as a document: the number the issue will give, the day, the lines, the base, IVA and a retention when there are any, the total, the server's warnings. «Назад» returns to the fields of the same draft; «Сохранить черновик» closes the sheet; «Выпустить счёт» issues it with the preview's token — with warnings only after the owner ticks «Выпустить с учётом предупреждений» |
| I6 | Done | — | «Счёт ACME/2026/3 выпущен.» with «Открыть в „Счетах“» (the contract chosen, the section opened) and «Закрыть» |

After the issue the invoice's parties, lines and total do not change — the sheet says so before the button, as «Счета» does.
