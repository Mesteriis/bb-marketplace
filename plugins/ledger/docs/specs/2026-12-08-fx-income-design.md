# Доход в валюте не EUR: счёт в USD, оплата в EUR

Задача: клиент вне ЕС (B2B, услуги разработки) получает счёт в USD и платит в USD, а на счёт владельца в EUR банк зачисляет евро после конвертации. Сейчас Ledger такой доход в расчёты не берёт:
- книги — «вне книги: нет курса» (`core/books/build.ts:31,95,117`);
- регистр расчётов отказывает в привязке (`adapters/bb/settlements/payments.ts:71`);
- IRPF без книг — «оплаты не в EUR не учтены» (`core/cashflow/tax.ts:368,593`, `core/settlements/excess.ts:28`);
- прогноз счета не в EUR не видит (`adapters/bb/composition/budget.ts:58`).

Доход клиента выпадает из 130/100 и книг. Этот документ — норма, проект и вопросы; спорное (курс, курсовая разница) не решено, а вынесено в §4.

## 1. Норма (сверено по BOE 08.12.2026; цитаты дословно)

Метки: **BOE** — дословно в консолидированном тексте boe.es; **AEAT** — только на сайте AEAT; **вторично** — текст Минфина из вторичного источника; **не подтверждено**.

### 1.1 IRPF: в EUR по какому курсу

- **Ст. 28.1 LIRPF** (BOE-A-2006-20764), **BOE**: «El rendimiento neto de las actividades económicas se determinará según las normas del Impuesto sobre Sociedades, sin perjuicio de las reglas especiales contenidas en este artículo, en el artículo 30 de esta Ley para la estimación directa…».
- **Ст. 14.1.b LIRPF**, **BOE**: «Los rendimientos de actividades económicas se imputarán conforme a lo dispuesto en la normativa reguladora del Impuesto sobre Sociedades, sin perjuicio de las especialidades que reglamentariamente puedan establecerse.»
- **Ст. 10.3 LIS** (BOE-A-2014-12328), **BOE**: «…la base imponible se calculará, corrigiendo, mediante la aplicación de los preceptos establecidos en esta Ley, el resultado contable determinado de acuerdo con las normas previstas en el Código de Comercio…».
- **Ст. 11.1 LIS**, **BOE**: «Los ingresos y gastos derivados de las transacciones o hechos económicos se imputarán al período impositivo en que se produzca su devengo, con arreglo a la normativa contable, con independencia de la fecha de su pago o de su cobro…».
- **PGC, NRV 11.ª «Moneda extranjera»** (RD 1514/2007, BOE-A-2007-19884), **BOE**:
  - 1.1: «Toda transacción en moneda extranjera se convertirá a moneda funcional, mediante la aplicación al importe en moneda extranjera, del tipo de cambio de contado, es decir, del tipo de cambio utilizado en las transacciones con entrega inmediata, entre ambas monedas, en la fecha de la transacción, entendida como aquella en la que se cumplan los requisitos para su reconocimiento.»
  - там же: «Se podrá utilizar un tipo de cambio medio del periodo (como máximo mensual) para todas las transacciones que tengan lugar durante ese intervalo… salvo que dicho tipo haya sufrido variaciones significativas…».
  - 1.2.1: «Al cierre del ejercicio se valorarán aplicando el tipo de cambio de cierre… Las diferencias de cambio, tanto positivas como negativas, que se originen en este proceso, así como las que se produzcan al liquidar dichos elementos patrimoniales, se reconocerán en la cuenta de pérdidas y ganancias del ejercicio en el que surjan.»
- **DGT V0933/2017** (**вторично**: копия на fiscal-impuestos.com; на petete не открыта). Случай почти наш: autónomo выставляет счета в валюте клиентам вне ЕС, банк зачисляет EUR по курсу дня cobro. Ответ: «…las posibles diferencias… originadas entre el momento del reconocimiento contable de la transacción y su posterior liquidación en euros… tienen la consideración de un ingreso o un gasto que se integra en la determinación del rendimiento de la actividad económica.»
- **Ст. 7.2 RIRPF** (BOE-A-2007-6820), **BOE** — только выбор критерия cobros y pagos; **правила курса при кассе нет** (не подтверждено).
- **Источник курса для IRPF** (ЕЦБ, Banco de España, банк) в NRV 11.ª и LIRPF **не назван** (не подтверждено).

Вывод:
- **При начислении** — курс spot на день devengo (допустим средний за месяц), разница при оплате — доход или расход дня оплаты;
- **при кассе** — прямой нормы нет; операция признаётся в день cobro, и естественное чтение — полученные EUR.

### 1.2 Комиссия банка за конвертацию

- Прямой нормы о «comisión por conversión» нет (не подтверждено).
- Общее основание **BOE**: ст. 28.1 LIRPF → ст. 10.3, 11.1 LIS. В закрытом перечне «Gastos no deducibles» ст. 15 LIS банковских комиссий нет.
- Ledger уже считает выделенную комиссию расходом дня оплаты (`f9c5413c`). Комиссия, зашитая в курс банка, отдельной строкой не видна: она уже уменьшила зачисленные EUR.

### 1.3 IVA

- **Ст. 69.Uno.1.º LIVA** (BOE-A-1992-28740), **BOE**: «Las prestaciones de servicios se entenderán realizadas en el territorio de aplicación del Impuesto… 1.º Cuando el destinatario sea un empresario o profesional que actúe como tal y radique en el citado territorio la sede de su actividad económica…».
  - Получатель — предприниматель в Грузии, поэтому услуга не в Испании: no sujeta por reglas de localización.
  - Это вывод от противного, а не прямой текст. Ст. 70 (особые правила) для услуг ПО по тексту не проверена.
  - Так же уже работает договор с клиентом в США (treatment `non_eu`, графа 120: `core/spain-tax/clients.ts:22`, `core/books/amounts.ts:28,51`).
- **Ст. 79.Once LIVA**, **BOE**: «En las operaciones cuya contraprestación se hubiese fijado en moneda o divisa distintas de las españolas, se aplicará el tipo de cambio vendedor, fijado por el Banco de España, que esté vigente en el momento del devengo.» Это статья о базе облагаемой операции. Для no sujeta курс графы 120 прямо не задан (не подтверждено); по аналогии — тот же курс.
- **Модель 303, графа 120** — **AEAT** (Pre303 2026, «Información adicional»): «Casilla 120. Operaciones no sujetas por reglas de localización excepto las incluidas en la casilla 123 … Base imponible de TODAS las operaciones no sujetas por reglas de localización que no están acogidas a la OSS…». В тексте BOE Orden EHA/3786/2008 графы — изображения, дословно не сверены.
- **Модель 349 — нет.** **BOE**, RIVA ст. 79.1.3.º: внутриобщинная услуга требует, чтобы она была «sujetas y no exentas en otro Estado miembro». Грузия — не государство-член.

### 1.4 Счёт (RD 1619/2012, BOE-A-2012-14696)

- **Ст. 2.1**, **BOE**: счёт обязателен за операции, «incluidas las no sujetas y las sujetas pero exentas del Impuesto».
- **Ст. 2.3.b.b''**: правила Reglamento обязательны, когда операция «se entienda realizada fuera de la Comunidad».
- **Ст. 6.1**, **BOE**:
  - отметка обязательна для exenta (6.1.j) и для «inversión del sujeto pasivo» (6.1.m);
  - **для no sujeta по локализации обязательной отметки в ст. 6 нет** (не найдено);
  - Ledger печатает «Operación no sujeta… art. 69 Ley 37/1992» (`core/invoices/forms.ts:20`, `print-document.ts:57`) — это практика, а не требование.
- **Ст. 11.1**, **BOE**: «…cuando el destinatario de la operación sea un empresario o profesional… las facturas deberán expedirse antes del día 16 del mes siguiente a aquél en que se haya producido el devengo…». Ledger уже следит за этим сроком (`core/invoices/issue-timing.ts`).
- **Ст. 12.1** (в задании — 12.2), **BOE**: «Los importes que figuran en las facturas podrán expresarse en cualquier moneda, a condición de que el importe del Impuesto que, en su caso, se repercuta se exprese en euros, utilizando a tal efecto el tipo de cambio a que se refiere el artículo 79.Once…». Налога в счёте нет, поэтому сумма в евро не обязательна.

Полный текст сверки с URL — в отчёте среза (`fx-norm.md` рядом с отчётом).

## 2. Что уже есть в коде

- **Счёт в USD** (`core/invoices/model.ts:9`): черновик, выпуск и PDF (en) с отметкой art. 69 работают для клиента `non_eu_business`. Валюта счёта равна валюте расчётов договора (`adapters/bb/invoices/store.ts:170`). Испанский IVA не в EUR выпуск отклоняет (`prints.ts:98`) — нашего клиента это не касается.
- **Курсы.** Курс расхода в валюте вводит владелец (курс, дата, источник: `ui/expense-reconciliation/expense-form.tsx:95`, `core/expenses/contracts.ts:34`), иначе берётся сумма списания в EUR (`core/books/amounts.ts:68`).
  - Официального источника USD→EUR в плагине нет. Есть ЦБ РФ (USD/RUB, EUR/RUB: `adapters/bb/billing-fx`), но это не Banco de España.
  - Нового внешнего источника без вопроса не добавляю.
- **Регистр** ведёт долг по тройке «клиент, договор, валюта» (`core/settlements/posting.ts:11`) и валюты не складывает. Платёж сейчас в одной валюте с договором (`core/settlements/contract.ts:17`).

## 3. Проект

### 3.1 Счёт (срез 1)

Счёт договора `conversion: none` с валютой расчётов USD — как есть: серия договора, en, отметка art. 69, срок ст. 11.1. Новое — курс счёта для IVA и начисления:
- `fx: { rate, on, source }`, как у расходов: владелец вводит курс Banco de España (tipo vendedor) на день devengo (ст. 79.Once);
- без курса счёт выпускается, а его графа 120 и доход по начислению стоят «вне книги: нет курса» — как сейчас, не ноль.

Литерал: октябрь 2026, 120 ч × 30,00 = **3 600,00 USD**.

### 3.2 Оплата в EUR счёта в USD (срез 2)

Банковская операция в EUR привязывается к договору в USD, если владелец ввёл, **сколько USD она покрыла** («Покрыто в валюте счёта»).

- **Регистр** ведёт долг в USD:
  - доли на счета и аванс — в USD, их сумма равна покрытому;
  - частичная оплата и переплата (аванс) — в USD, как в валюте договора.
- **Деньги** — фактические EUR из банка, без пересчёта: `bank: { currency: "EUR", netMinor, feeMinor }`.
- **Комиссия банка** — расход владельца в EUR. Долга клиента она не гасит: клиент заплатил свои USD целиком, поэтому движения `fee` в регистре USD нет.
- **Выводятся и показываются:** курс платежа = (EUR зачислено + комиссия) / USD покрыто — «курс банка 0,9209 EUR за USD» (3 315,24 / 3 600,00).
- Старые платежи (всё в одной валюте) не меняются: без `bank` платёж читается как сейчас, его токен предпросмотра — прежний.
- Счёт договора в USD принимает и операции в EUR: импорт выписки и список «не связанных поступлений» берут операцию в валюте договора или в EUR для договора не в EUR (`adapters/bb/reconciliation/service.ts`, `payable`). Для договоров в EUR ничего не меняется.
- Пока нет среза 3, такой платёж в книгах и IRPF стоит «вне книги: нет курса» (валюта USD), как прежде стоял бы любой USD-платёж. Выделенная комиссия в EUR тоже ждёт среза 3.

Литералы среза 2:
- 3 600,00 USD покрыто платежом 3 315,24 EUR без комиссии — долг 0, курс банка 0,9209;
- тот же счёт, 3 300,00 EUR зачислено и комиссия 15,24 EUR — долг 0, расход 15,24 EUR;
- частичная оплата 2 000,00 USD (1 842,00 EUR) — долг 1 600,00 USD;
- переплата 3 700,00 USD покрыто — аванс 100,00 USD.

### 3.3 Книги и расчёты IRPF в EUR (срез 3; ждёт ответа на §4, вопросы 1–2)

- **По кассе** (рекомендация, вопрос 1): доход дня оплаты = **полученные EUR + выделенная комиссия**. Это сумма, которой клиент погасил свой USD-долг в евро; комиссия, как сейчас, — расход того же дня. Курс показан как курс банка (выведенный). Курсовой разницы при кассе нет: признание и погашение — одна дата.
- **По начислению** (вопрос 2): доход дня devengo = USD × курс счёта (§3.1). При оплате разница «(EUR + комиссия) − EUR начисления» — строка «Курсовая разница» дня оплаты: доход, если положительна, расход, если отрицательна (NRV 11.ª, DGT V0933/2017). Переоценка открытого долга на 31.12 (NRV 11.ª 1.2.1) — вопрос бухгалтеру 3; без ответа не делается.
- **Аванс** в USD по кассе — доход дня поступления в EUR, как сейчас для EUR.
- **Без курса** (начисление без курса счёта; касса без суммы EUR) — «вне книги: нет курса», не ноль, как сейчас.
- **Тот же путь без книг:** `cashflow/tax.ts`, `settlements/income.ts`, `excess.ts`. Текст «оплаты не в EUR в расчёт не входят» заменяется: оплата, у которой есть EUR, входит.
- **IVA:** графа 120 = USD × курс счёта (ст. 79.Once по аналогии, вопрос 4); 349 — нет.

### 3.4 Прогноз и бюджет (срез 4)

- Ставка в USD даёт ожидаемый доход в EUR по **последнему известному курсу Ledger** — курсу последней оплаты в USD этого договора, иначе курсу последнего счёта. Рядом пометка «оценка по курсу от {дата}».
- Курса нет — счёт в прогноз не входит. Его долг в USD и так виден отдельной строкой «Ожидаемые поступления» в кешфлоу (`core/cashflow/receivable.ts`) и к евро не прибавляется. Нового внешнего источника нет.
- Сделано: `core/forecast/foreign.ts`, `adapters/bb/forecast/sources.ts` (`lastBankRate`, `foreignExpectedInvoices`).
- RUB и EUR по-прежнему не складываются.

### 3.5 «Старое = новое» (страж)

- На данных, где всё в EUR, ответы расчётных RPC побайтно равны `ee87d5c9`. Ветка `origin/main` `c12234b0` содержит тот же код Ledger, что `d30a2444`. Фикстуру страж снимает кодом базовой версии во временной копии — как `tests/periods/calc-guard.test.ts` в K3a.
- Существующие стражи, закрепляющие «USD вне дохода» (`tests/k2b-3/core-accrual-old-equals-new.property.test.ts:53,80`), меняются осознанно в срезе 3. Их USD-продажи без курса и без EUR-оплаты остаются вне дохода, как прежде.

### 3.6 Срезы

| Срез | Что | Готово, когда |
|---|---|---|
| 1 | счёт в USD — уже работает (тест `tests/fx-income/invoice.test.ts`); курс счёта (`fx`) и графа 120 — после ответов 2, 4, 5 | черновик, выпуск, PDF с отметкой; без курса — «нет курса» |
| 2 | оплата EUR ↔ счёт USD в регистре; форма «Покрыто в USD» — **сделано** | литералы §3.2; старые платежи побайтно |
| 3 | доход в EUR в книгах и в IRPF без книг | после ответов 1–2; страж `ee87d5c9` |
| 4 | прогноз по последнему курсу — **сделано** | пометка «оценка по курсу … от …» |

## 4. Спорное: варианты, рекомендация, вопросы

**Владельцу и бухгалтеру:**

1. **Доход по кассе в EUR — какой суммой?**
   - (а) полученные EUR + выделенная комиссия (курс банка);
   - (б) USD × официальный курс дня cobro (ЕЦБ или Banco de España), а разница с полученными EUR — отдельная курсовая разница;
   - (в) полученные EUR без комиссии; комиссия тогда не расход.

   **Рекомендация — (а).** При кассе операция признаётся и погашается в один день, поэтому разницы между ними нет. Полученные евро — документ (выписка), курс внешнего источника не нужен, и это совпадает со случаем V0933/2017, где банк зачисляет EUR по курсу дня cobro. Комиссия остаётся расходом, как уже принято (`f9c5413c`). Вариант (б) требует официального источника курса, которого в Ledger нет.
2. **Начисление: курс devengo и разница при оплате.**
   - (а) курс счёта, введённый владельцем (Banco de España, tipo vendedor, на день devengo), разница при оплате — строка «Курсовая разница»;
   - (б) средний курс месяца (NRV 11.ª допускает);
   - (в) ЦБ РФ кросс-курсом (есть в плагине) — не рекомендую: не испанский и не spot EUR/USD.

   **Рекомендация — (а).** Один курс для IVA (графа 120) и IRPF, вводит владелец, как у расходов.
3. **Бухгалтеру:** переоценка открытого USD-долга на 31.12 (NRV 11.ª 1.2.1) для estimación directa simplificada — делать ли? Рекомендация — нет до ответа; долг, переходящий год, — заметка.
4. **Бухгалтеру:** курс графы 120 для no sujeta — по ст. 79.Once (Banco de España на devengo) по аналогии?
5. **Владельцу:** источник курса — ввод вручную (как у расходов) или подключить официальный источник (ЕЦБ или Banco de España)? Рекомендация — вручную сейчас. Новый внешний источник — отдельный срез с вашего разрешения.
6. **Владельцу:** на какой счёт приходит оплата этого клиента. Если это счёт, к которому привязан **другой** договор (например, общий BBVA с договором в EUR), привязка откажет: «Расчётный счёт не относится к выбранному договору клиента». Это правило было и раньше, его не менял. Варианты:
   - (а) у договора в USD свой расчётный счёт — работает сейчас;
   - (б) поступление на счёт без договора («свой счёт») — работает сейчас;
   - (в) разрешить договору принимать оплату на счёт другого договора — отдельное решение.

   Рекомендация — (а) или (б).
7. **Бухгалтеру:** ст. 70 LIVA (особые правила локализации) для услуг разработки ПО клиенту-предпринимателю в Грузии — подтвердить, что действует общее правило ст. 69.Uno.1.º.
