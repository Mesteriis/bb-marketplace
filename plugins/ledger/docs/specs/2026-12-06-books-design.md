# K2a — книги доходов и расходов (libros registro)

Статус: срез K2a, 2026-12-06, после проверки 1. Книги — второй, независимый счёт: суммы каждого документа книга считает
сама, своими чистыми функциями в `src/core/books`, и сверяется с действующими расчётами (303, 349, IRPF года) как с другой
реализацией. Расчёты читают книги со следующего среза (K2b).

## 1. Норма (сверено по первоисточникам 2026-12-06)

### IRPF — Orden HAC/773/2019, de 28 de junio (BOE-A-2019-10487, BOE № 170 от 17.07.2019, действует с 01.01.2020; консолидированная редакция от 04.12.2020) — https://www.boe.es/eli/es/o/2019/06/28/hac773/con
- Ст. 6.1 (профессиональная деятельность в estimación directa): «a) Libro registro de ingresos. b) Libro registro de gastos. c) Libro registro de bienes de inversión. d) Libro registro de provisiones de fondos y suplidos.» Ст. 6.3: в книге провизий и суплидо «se anotarán, con la debida separación: a) El número de la anotación. b) La naturaleza del movimiento: provisión de fondos o suplido. c) Las fechas en que las provisiones o suplidos se hubieran producido o pagado. d) El importe de los mismos. e) El nombre y apellidos, razón social o denominación completa y número de identificación fiscal del pagador de la provisión o perceptor del suplido. f) El número de la factura en el que se refleje la operación.»
- Ст. 1.1: estimación directa simplificada обязана вести «a) Libro registro de ventas e ingresos. b) Libro registro de compras y gastos. c) Libro registro de bienes de inversión.» Ст. 6.1: для профессиональной деятельности — книги «ingresos / gastos / bienes de inversión» и «d) Libro registro de provisiones de fondos y suplidos».
- Ст. 2.1 (ventas e ingresos): «a) El número de la factura expedida, y en su caso la serie»; «b) La fecha de expedición de la factura y la fecha de realización de las operaciones, en caso de que sea distinta»; c) имя и «número de identificación fiscal del destinatario»; d) concepto по разбивке последней декларации IRPF; e) «Importe de la operación o… la base imponible… el tipo impositivo aplicado y la cuota tributaria»; f) «se consignará separadamente el tipo de retención aplicado… y el importe retenido». Ст. 2.3: «deberán anotarse por separado las facturas rectificativas».
- Ст. 3.1 (compras y gastos): те же поля, NIF — «del obligado a su expedición»; f) «El importe que es considerado gasto a efectos del Impuesto sobre la Renta».
- Ст. 4.3 (bienes de inversión): «El valor de adquisición, así como el valor amortizable», дата начала использования, метод, %, квота, накопленная амортизация, выбытие.
- Ст. 9.1: «se totalizarán, en todo caso, por trimestres y años naturales»; ст. 9.2: «Las anotaciones registrales deberán hacerse expresando los valores en euros.»
- Ст. 10.1: записи — «antes de que finalice el plazo para realizar la declaración e ingreso de los pagos fraccionados»; ст. 11: исправлять «inmediatamente que se adviertan».
- Ст. 12: книги IRPF «podrán ser utilizados a efectos del Impuesto sobre el Valor Añadido, siempre que se ajusten a los requisitos» (зеркально — ст. 62.3 RIVA). Отдельного перечня дополнительных полей для совместного ведения в приказе нет — применяются требования ст. 63–64 RIVA.
- Преамбула: AEAT «publicará en su página web un formato tipo de libros registros» (только в преамбуле).

### IVA — Real Decreto 1624/1992, Reglamento del IVA (BOE-A-1992-28925, консолидированная редакция от 25.11.2026) — https://www.boe.es/buscar/act.php?id=BOE-A-1992-28925
- Ст. 62.1: «a) Libro registro de facturas expedidas. b) Libro registro de facturas recibidas. c) … bienes de inversión. d) … determinadas operaciones intracomunitarias.» Ст. 62.6: SII обязателен только для помесячно подающих (ст. 71.3).
- Ст. 63.3: «se inscribirán, una por una, las facturas expedidas y se consignarán el número y, en su caso, serie, la fecha de expedición», дата операции, имя и NIF получателя, база, ставка, квота; ст. 63.6 — rectificativas отдельно.
- Ст. 64.1, 64.4: полученные счета нумеруются (número de recepción); «Se consignarán su número de recepción, la fecha de expedición, la fecha de realización de las operaciones», имя и NIF выставившего, база, ставка, квота.
- Ст. 65.1: «Los sujetos pasivos del Impuesto sobre el Valor Añadido que tengan que practicar la regularización de las deducciones por bienes de inversión, según lo dispuesto en los artículos 107 a 110… deberán llevar… un Libro Registro de bienes de inversión.» — книга IVA W только для тех, кто регуляризует вычеты (у владельца пропорции нет — книга IVA W пустая; амортизация — часть IRPF).
- Ст. 66: книга «determinadas operaciones intracomunitarias» — перемещения товаров, работы над товарами, consignment stock. У владельца (услуги) таких операций нет; книга не ведётся.
- Ст. 68.1: «por orden de fechas, sin espacios en blanco y sin interpolaciones, raspaduras ni tachaduras».
- Ст. 69.1: записи «en el momento en que se realice la liquidación y pago del impuesto relativo a dichas operaciones o, en cualquier caso, antes de que finalice el plazo legal»; ст. 69.3 — полученные «dentro del período de liquidación en que proceda efectuar su deducción».
- Ст. 70.1: «Cuando los empresarios o profesionales hubieran incurrido en algún error material al efectuar las anotaciones registrales… deberán rectificarlas tan pronto tengan constancia de que se han producido. Esta rectificación deberá efectuarse mediante una anotación o grupo de anotaciones que permita determinar, para cada período de liquidación, el correspondiente impuesto devengado y soportado, una vez practicada dicha rectificación.»

### Формат AEAT (формат tipo, XLSX)
- Страница AEAT «Libros registro» и «Formato electrónico de los libros registro» (обновлено 04.12.2026); файлы: «Formatos electrónicos de los Libros Registro del IVA y del IRPF» (PDF, версия 18.02.2026, «Especificaciones 2025-2026») и «Diseños de registro normalizados… formato XLSX» — https://sede.agenciatributaria.gob.es/static_files/AEAT/LSI.xlsx (обновлено 01.01.2026). Колонки прочитаны из LSI.xlsx (копия заголовков: ledger-core-work/k2a-aeat-lsi-columns.txt).
- Три листа совместного ведения IVA + IRPF: `EXPEDIDAS_INGRESOS` (тип книги U — «Unificado de Facturas Emitidas -IVA- y de Ventas e Ingresos -IRPF-»), `RECIBIDAS_GASTOS` (V), `BIENES-INVERSIÓN` (W). Имя файла — «Ejercicio + NIF + тип книги + имя» (PDF, разд. 2).
- Шаблон: «En los Libros Registro de llevanza conjunta del IVA y del IRPF, cuando exista discrepancia entre el valor del periodo correspondiente a la autoliquidación del IVA y el del IRPF, se consignará el que corresponda al IVA.» — период записи = период IVA.
- Исправление счёта — «por sustitución» (запись с минусом и новая) или «por diferencias» (одна запись с разницей): LSI.xlsx, лист EXPEDIDAS_INGRESOS, пояснение в строке 19 листа (ссылки на поля «Tipo de Factura» — пометки (8) и (9) в заголовках). Номера, которые в коде названы «row N of the notes», — это номера строк листа с пояснениями, не номера пометок шаблона.
- Числа — «Decimal(12,2)» с запятой, без разделителя тысяч, минус слева; даты — dd/mm/yyyy.

Не подтверждено по первоисточнику: полное соответствие каждой категории расхода Ledger коду «Concepto de Gasto» (G01…G46) — в выгрузке колонка пустая и названа в `gaps`. Не подтверждено и выбор критерия без решения владельца: Ledger (и книга вслед за расчётом) без выбора считает доход по кассе, хотя по общему правилу ст. 14 LIRPF — начисление, а касса (ст. 7.2.1º RIRPF) — по выбору; вопрос бухгалтеру.

## 2. Независимость книги (проверка 1)

Книга считает суммы сама. Общими с расчётами остаются **только** (тест `tests/books/independence.test.ts` держит этот список):
- **документы** как их хранят: счета Ledger (`readInvoiceCatalog`, `partySnapshots` — строки, ставки и квоты, зафиксированные при выпуске, суплидо, удержание, исправительные счета, аннулирование), счета расчётов месяца и MacTower, расходы Ledger и списания (`spainTax.bookContext`), решение владельца по счёту и по поставщику, отметки компенсаций (`openExpenseMarks`), платежи регистра взаиморасчётов, основные средства и версии escaso valor (`openIrpfStore`, `lawRules`), критерий года;
- **какие документы — один**: дубли регистра (`invoicesOutOfDebt`), списание, оплатившее счёт (`matchDebits`), классификация операций autónomo (`bookContext`);
- **размещение по периодам и состав подачи**: `placeSales`, `placePurchase`, `placePurchase349`, `filings` (placement.ts, списки состава, предварительные списки);
- данные нормы и текст: группы таблицы амортизации (`assetGroups`), страны ЕС (`isEuCountry`), `euro`.

Книга **не импортирует** функции, считающие суммы: `vatQuarter`/`purchaseRows`/`quotaOf` (303), `form349Of`, `clientTreatment`, `invoiceHint`, `computeYear`/`yearTaxTarget`/`yearTotals` (130), `irpfDeductions`, `depreciationOf`/`depreciationThrough`/`writeOffs`, `annualEstimate` (100), `incomeShares`/`ivaIncome`, `vatSalesOf`/`lineQuota`/`rectificationAmount`, `manualTaxRows`, `liveQuarterFrom`. С ними сверка сравнивает, а не строит.

Что книга считает сама (`src/core/books`):
- `amounts.ts` — режим продажи по клиенту (ст. 69, 84 LIVA), квота по ставке счёта или зафиксированная счётом; режим покупки — только по слову владельца (подсказки расчёта книга не берёт), база и вычет испанского IVA с долей делового использования (ст. 95), самоначисленная квота 21 % (ст. 84.Uno.2º, 85), расход IRPF — деловая часть цены без вычтенного IVA (HAC/773 ст. 3.1.f), евро по курсу владельца или по списанию;
- `income.ts` — доход IRPF: по начислению — база части счёта на её дату; по кассе — доля базы в оплате регистра (брутто комиссии; комиссия — расход), переплата — деньги клиента, не доход; удержание — с базой или с каждым поступлением;
- `depreciation.ts` — амортизация по таблице (Orden 27.03.1998) по дням, свободное списание по версиям escaso valor; квота закрытого квартала — одна запись, текущий квартал — оценка, не запись;
- исправления счетов: квота исправления — разность квот строки до и после (зафиксированная квота при выпуске для всей базы).

## 3. Модель (src/core/books)

Книги ведения совместные (ст. 12 HAC/773/2019, ст. 62.3 RIVA): три книги по формату AEAT и книга провизий и суплидо (ст. 6.1.d).

| Книга | Что в ней | Источник |
|---|---|---|
| `issued` (U) | части счетов клиентам (Ledger — по строкам, исправления, аннулирования; расчёты месяца; MacTower): IVA-часть, при начислении — доход с удержанием; поступления регистра (`income:…`) — доход и удержание при кассовом критерии | документы счетов, платежи регистра |
| `received` (V) | покупки (расходы Ledger и списания без счёта) одной совместной записью: IVA-часть и расход IRPF; расходы вне IVA (`cost:…`, RETA, комиссии); возмещения клиентом вне счёта (`compensation:…`) | расходы, списания, решения владельца |
| `assets` (W) | амортизация закрытых кварталов, по средству | основные средства «IRPF» |
| `provisions` | суплидо счетов (ст. 6.1.d, 6.3 HAC/773/2019; провизий Ledger не ведёт) | строки счетов с видом «suplido» |

Запись (`BookEntry`): книга; документ (ключ, как в составе подачи: `sale:…`, `purchase:…`; плюс `income:…`, `cost:…`, `compensation:…`, `asset:<id>:<год>Q<квартал>`, `suplido:…`); номер (у исправления — номер исправительного счёта); контрагент (снимок реквизитов); дата операции и дата выпуска/получения; период; валюта; IVA-часть; IRPF-часть (сумма, дата, удержание и его ставка); `outside`/`foreign`; `held`, `filed`; `amountMinor` (суплидо, сумма поступления); номер записи; `reverses` у сторно; `difference` у записи по разнице.

Правила:
- Записи только добавляются. Изменился документ — сторно прежней записи (те же суммы со знаком минус, `reverses`) и новая запись. Документ исчез — только сторно. Это «por sustitución» шаблона AEAT.
- Период — из единого правила размещения K1 (`placement.ts`, списки состава поданных деклараций, предварительные списки, rectificativa). Второго правила периода нет: книга берёт размещённые ряды 303 и источники 130 как есть. Документ, удержанный предварительным списком, стоит в книге без IVA-части (`held`) — или, если его уже считает 349, в периоде 349 с отметкой `held303`.
- Документ поданного периода (он в списке состава 303) после изменения не сторнируется: изменение пишется рядом записью «по разнице» с отметкой `difference` (ст. 70.1 RIVA — группа записей, по которой для каждого периода определяется налог после исправления), поданная запись стоит. Остальное — «por sustitución».
- Документ в каждой книге — в одном периоде (сумма записей по документу не равна нулю не более чем в одном периоде книги).
- Испанские книги — только EUR. Документ в другой валюте без суммы в EUR — запись `outside: "no_rate"` с суммой в своей валюте и со своим знаком (`foreign`), в 303 не сравнивается, в сверке — в списке «вне книги».
- Документ, который предварительный список держит для 303 (подача периода не записана), а 349 уже считает, стоит в периоде 349 с отметкой `held303` и в итоги и сверку 303 не входит; после записи подачи — сторно и новая запись там, где его ставит 303.
- Исправление и аннулирование записываются под номером исправительного счёта (`…/R/n`, ст. 63.6 RIVA), а не исправляемого.

## 4. Проведение (src/adapters/bb/books)
- Таблица `ledger_books_entries` (добавляется; прежние таблицы не меняются; участвует в копиях; копии прежних версий восстанавливаются без неё).
- `books.post`: строит записи из документов (`sources.ts` → `core/books/build.ts`) и добавляет сторно и новые (или запись «по разнице» для поданного периода) там, где записанное отличается. Детерминированно и идемпотентно. Журнал — число записей, без сумм и текста.
- `books.check`: ошибки — повреждённая строка (не читается), повтор номера, две действующие записи, остаток в двух периодах; отдельно — что ждёт «Провести» (не проведён, изменён, исчез). Не нажатое сегодня «Провести» ошибкой не считается. Номер следующей записи — после наибольшего в таблице.
- Ничего не применяется само: проводит владелец кнопкой «Провести» на экране (или RPC); расчёты в K2a книги не читают.

## 5. Сверка двух счётов (`books.reconcile`)
Сравнивается счёт книги по документам (не проведённые записи — книга считается из документов, непроведённое расхождением не является) с тем, что показывают расчёты:
- 303 — по документу и периоду против `spainTax.quarter` (поданный квартал — как подан); документы в другой валюте без курса не сравниваются с обеих сторон и перечислены в `outside` в своей валюте;
- 349 — по оператору и ключу: строки, rectificaciones (исправленная − заявленная), complementarias;
- IRPF года — доход и расходы с амортизацией (записанные кварталы плюс оценка текущего) против сбора года модели 130 (`yearTotals`) и против модели 100 — только за год, который модель 100 считает (в январе она ещё считает прошлый).

Расхождение называет документ и обе суммы. Объяснение расчёта принимается только на точную сумму:
- «rectificativa подана — документ в её составе, квота совпадает с записанной» — сумма квот книги по документам записанной rectificativa равна её `quotaMinor`;
- «не вошло в поданную 303 — autoliquidación rectificativa за этот период» — расчёт показывает документ отдельно на те же суммы;
- «изменилось после подачи — …» — разница книги и поданной формы равна строке «После подачи»;
- «режим счёта не подтверждён владельцем…» — расчёт взял режим по своей подсказке, книга IVA не считает (и только это);
- IRPF: «год закрыт…» — модель 100 держит цифры закрытия, а книга равна сегодняшнему сбору года (разница — то, что изменилось после закрытия).
Всё остальное — расхождение без объяснения: дефект книги исправляется, дефект расчёта описывается и не исправляется молча.

Найденные дефекты расчёта (не исправлены, литеральные тесты в `tests/books/rpc.test.ts`): (1) аванс клиента — переплата или остаток после исправления оплаченного счёта — входит в доход IRPF (6 409,52 вместо 6 354,68); (2) счёт без IVA с удержанием — доход по оплате берётся за вычетом удержания (850,00 вместо 1 000,00), т. к. доля базы не считается, когда база ≥ суммы к оплате; (3) комиссия банка, удержанная из оплаты, уменьшает доход на свою долю базы (6 391,74), а не идёт расходом целиком (книга: доход 6 400,00, расход 10,00).

## 6. Экран и выгрузка
- «Книги» в разделе «Отчётность»: вкладки по четырём книгам, квартал или год, итоги по кварталам и году (ст. 9.1 HAC/773/2019), строка = документ с переходом в его раздел (не к самому документу), отметки (сторно, по разнице, 349, rectificativa, удержано, вне книги, удержание IRPF); амортизация текущего квартала — отдельной таблицей «оценка, в книгу не проведено»; блок сверки («Сходятся» / расхождения, «ждёт «Провести»: N», «вне книги»); «Провести».
- Выгрузка — одна книга года одним файлом, по колонкам формата AEAT (LSI.xlsx, сверено с его пояснениями): имя «Ejercicio + NIF + тип (U/V/W) + имя»; шапка — строки 1–10 шаблона (NIF и имя — из карточки дела autónomo в реестре; не одно дело — отказ с объяснением); строка на часть счёта и строка на каждое поступление с повтором данных счёта, доходом и удержанием (кассовый критерий); «Fecha Expedición» и «Fecha Operación» в своих колонках; период — период IVA; числа — текст «1234,56»; «Número Recepción» полученных — по порядку получения в году, записи без счёта («SF») — своей нумерацией; сторно и записи по разнице — своими строками со знаком. Чего нет — экран и ответ RPC перечисляют (`gaps`): «Actividad» (код и эпиграф IAE), «Serie» отдельно от номера, «Concepto de Gasto», cuota soportada и итог при доле делового использования, у основных средств — вид, метод, процент, стоимость. Файл не для прямой загрузки в AEAT.
- Книга провизий и суплидо — своя форма Ledger по ст. 6.3 HAC/773/2019 (у AEAT формата нет); «perceptor del suplido» не заполнен (в счёте его нет).
