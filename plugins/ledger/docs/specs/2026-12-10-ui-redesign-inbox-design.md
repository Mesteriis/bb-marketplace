# Ledger UI redesign, part 7: Inbox — everything that waits for the owner, in one queue

Source: mockup `03-meetings.png` (Inbox: «Все / Встречи / Банк / Документы / Налоги», three figures, the meetings of the
day with the task to write the time to, the write-off beside). In Ledger every such decision already has its screen:
the meetings' queue in «Время и встречи», the questions of ZenMoney, the transfers, the periods, the contracts'
reviews and deadlines, the radar. This part makes the area's first page, «Очередь»: one list of what waits, by the
mockup's groups, each row leading to the screen where it is decided. Reads only; no server change. The write-off of
a meeting stays in «Время и встречи» — the page lists the meetings that wait and leads there.

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| N1 | Groups | «Все / Встречи / Банк / Документы / Налоги» with counts | the same five, a count on each: «Встречи» — the meetings' queue of Ledger's month and the month before that waits for the owner (ready, needs a check, no task, several tasks); «Банк» — the questions of ZenMoney and the suggested transfers; «Документы» — the contracts' reviews not opened and the packages' deadlines; «Налоги» — the periods' findings, the dry-run rows and the radar's queue |
| N2 | Figures | «Встречи за день», «Ожидают подтверждения», «Списано в Jira» | «Ждёт решения» (everything of the four groups), «Встречи к разбору» with their minutes in the note, «Учтено встреч за месяц» (written off, the month of today) |
| N3 | Queue | the meetings with a suggested task | the rows of the chosen group: a title, what is asked, the count, «›»; a row opens its screen («Встречи к разбору» — «Время и встречи» on the meetings' tab). Under «Встречи» also the waiting meetings themselves, up to eight: the day, the title, the minutes, the state («Готова», «Нужна проверка», «Нет задачи», «Несколько задач») |
| N4 | Write-off | task, minutes, comment, «Подтвердить и списать» | not here: «Разобрать во „Времени и встречах“» leads to the queue that writes |
| N5 | «Закрыть рабочий день» | the page's action | not here: Ledger has no such operation |

Rights: the meetings need the time right, the contracts' rows the registry right, the rest the archive right; a group
whose right the session lacks says so instead of showing zero. A source that fails keeps its row without a count; the
total then reads «не меньше N». The meetings' queue may be incomplete (Meetings unreachable): its warning is shown.
