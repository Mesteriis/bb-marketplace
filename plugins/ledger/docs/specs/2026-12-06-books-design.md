# K2a — книги доходов и расходов (libros registro)

Статус: срез K2a, 2026-12-06. Книги строятся рядом с действующими расчётами и сверяются с ними до цента. Расчёты
читают книги со следующего среза (K2b).

## 1. Норма (сверено по первоисточникам 2026-12-06)

### IRPF — Orden HAC/773/2019, de 28 de junio (BOE-A-2019-10487, BOE № 170 от 17.07.2019, действует с 01.01.2020; консолидированная редакция от 04.12.2020) — https://www.boe.es/eli/es/o/2019/06/28/hac773/con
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
- Ст. 65.4: книга bienes de inversión — только для тех, кто регуляризует вычеты по ст. 107–110 LIVA (у владельца пропорции нет — книга IVA W пустая; амортизация — часть IRPF).
- Ст. 66: книга «determinadas operaciones intracomunitarias» — перемещения товаров, работы над товарами, consignment stock. У владельца (услуги) таких операций нет; книга не ведётся.
- Ст. 68.1: «por orden de fechas, sin espacios en blanco y sin interpolaciones, raspaduras ni tachaduras».
- Ст. 69.1: записи «en el momento en que se realice la liquidación y pago del impuesto relativo a dichas operaciones o, en cualquier caso, antes de que finalice el plazo legal»; ст. 69.3 — полученные «dentro del período de liquidación en que proceda efectuar su deducción».
- Ст. 70.1: исправления — «tan pronto tengan constancia… para cada período de liquidación».

### Формат AEAT (формат tipo, XLSX)
- Страница AEAT «Libros registro» и «Formato electrónico de los libros registro» (обновлено 04.12.2026); файлы: «Formatos electrónicos de los Libros Registro del IVA y del IRPF» (PDF, версия 18.02.2026, «Especificaciones 2025-2026») и «Diseños de registro normalizados… formato XLSX» — https://sede.agenciatributaria.gob.es/static_files/AEAT/LSI.xlsx (обновлено 01.01.2026). Колонки прочитаны из LSI.xlsx (копия заголовков: ledger-core-work/k2a-aeat-lsi-columns.txt).
- Три листа совместного ведения IVA + IRPF: `EXPEDIDAS_INGRESOS` (тип книги U — «Unificado de Facturas Emitidas -IVA- y de Ventas e Ingresos -IRPF-»), `RECIBIDAS_GASTOS` (V), `BIENES-INVERSIÓN` (W). Имя файла — «Ejercicio + NIF + тип книги + имя» (PDF, разд. 2).
- Шаблон: «En los Libros Registro de llevanza conjunta del IVA y del IRPF, cuando exista discrepancia entre el valor del periodo correspondiente a la autoliquidación del IVA y el del IRPF, se consignará el que corresponda al IVA.» — период записи = период IVA.
- Исправление счёта — «por sustitución» (запись с минусом и новая) или «por diferencias» (одна запись с разницей) — шаблон, прим. 19.
- Числа — «Decimal(12,2)» с запятой, без разделителя тысяч, минус слева; даты — dd/mm/yyyy.

Не подтверждено по первоисточнику: полное соответствие каждой категории расхода Ledger коду «Concepto de Gasto» (G01…G46) — в выгрузке для расходов Ledger ставится код только там, где категория однозначна (см. §5), иначе колонка пустая с вопросом бухгалтеру.

## 2. Модель (src/core/books)

Книги ведения совместные (ст. 12 HAC/773/2019, ст. 62.3 RIVA): три книги по формату AEAT.

| Книга | Что в ней | Источник |
|---|---|---|
| `issued` (U) | счета клиентам: Ledger (K1, исправления, аннулирования), billing, перенос MacTower; IVA-часть и IRPF-часть (ingreso computable); отдельные записи `collection` — поступления, когда IRPF по кассе | ряды 303 (spain-tax), источники 130 (cashflow) |
| `received` (V) | расходы Ledger, списания без счёта (по поставщику), расходы IRPF вне IVA (RETA, банк): IVA-часть (база, квота, вычет) и IRPF-часть (gasto deducible) | ряды 303, модель вычетов IRPF |
| `assets` (W) | основные средства и амортизация года | модель вычетов IRPF (амортизация) |

Запись (`BookEntry`): книга; документ-источник (ключ документа, как в составе подачи: `sale:…`, `purchase:…`, плюс `income:…`, `expense:…`, `asset:…`); номер документа; контрагент (имя и NIF — из снимка реквизитов счёта, для расходов — из решения по счёту); дата записи; дата операции (собственная) и дата периода; период `{год, квартал}`; валюта; IVA-часть (вид: внутренняя / ЕС / вне ЕС / самоначисление…, база, ставка, квота, вычитаемая квота, период 349 и ключ 349) и IRPF-часть (сумма для IRPF, дата для IRPF, удержание); признак `outside: "no_rate"` для документа в другой валюте без суммы в EUR (не нуль); ссылка `reverses` у сторнирующей записи.

Правила:
- Записи только добавляются. Изменился документ — сторно прежней записи (те же суммы со знаком минус, `reverses`) и новая запись. Документ исчез — только сторно. Это «por sustitución» шаблона AEAT.
- Период — из единого правила размещения K1 (`placement.ts`, списки состава поданных деклараций, предварительные списки, rectificativa). Второго правила периода нет: книга берёт размещённые ряды 303 и источники 130 как есть. Удержанный предварительным списком документ в книге не числится до записи подачи.
- Документ в каждой книге — в одном периоде (сумма записей по документу не равна нулю не более чем в одном периоде книги).
- Испанские книги — только EUR. Документ в другой валюте без суммы в EUR — запись с `outside: "no_rate"` без сумм.
- Документ, который предварительный список держит для 303 (подача периода не записана), а 349 уже считает, стоит в периоде 349 с отметкой `held303` и в итоги и сверку 303 не входит; после записи подачи — сторно и новая запись там, где его ставит 303.
- Исправление и аннулирование записываются под номером исправительного счёта (`…/R/n`, ст. 63.6 RIVA), а не исправляемого.

## 3. Проведение (src/adapters/bb/books)
- Таблица `ledger_books_entries` (добавляется; прежние таблицы не меняются; участвует в копиях; копии прежних версий восстанавливаются без неё).
- `books.post`: строит желаемые записи из текущих данных и добавляет сторно и новые там, где записанное отличается. Детерминированно (одинаковые данные — одинаковые записи) и идемпотентно (повтор ничего не добавляет). Журнал — число записей, без сумм и текста.
- `books.check` (по образцу `settlements.check`): нет двойных записей; нет документа с остатком в двух периодах одной книги; сумма записей по каждому документу равна источнику; нет непроведённого.
- Ничего не применяется само: проводит владелец кнопкой «Провести» на экране (или RPC); расчёты в K2a книги не читают.

## 4. Сверка «книга = действующий расчёт» (`books.reconcile`)
По каждому кварталу и году:
- 303 (графы) — сумма IVA-частей книг `issued` и `received` периода против `spainTax.quarter` (по документу и по графам);
- 349 — EU-записи по периоду 349 против `form349`;
- 130 и `irpf.annual` — IRPF-части книг (доход, расходы) и амортизация `assets` против источников цели года (`yearTaxTarget`: income, expenses, амортизация модели).

Расхождение называет документ и обе суммы. Расхождения делятся на дефекты книги (исправляются) и разницы, которые объясняет сам расчёт; такие помечаются, а не скрываются. Объяснения (в порядке проверки):
- «rectificativa подана — документ в составе периода после неё» — документ из записанной rectificativa: книга держит его в периоде, поданная форма — нет;
- «не вошло в поданную 303 — autoliquidación rectificativa за этот период» — расчёт показывает его отдельно в более позднем квартале;
- «изменилось после подачи — …» — разница равна строке «После подачи» поданного квартала;
- IRPF: «год закрыт — модель 100 держит цифры закрытия».
Для 349 сравниваются суммы по оператору и ключу (строки), rectificaciones (исправленная − заявленная) и complementarias. Сверка загружает все кварталы от первого до текущего.

## 5. Экран и выгрузка
- «Книги» в разделе «Отчётность»: вкладки по книгам, квартал или год, итоги по кварталам и году (ст. 9.1 HAC/773/2019), строка = документ со ссылкой; блок сверки (зелёный или список расхождений); «Провести».
- Выгрузка XLSX по формату AEAT: листы `EXPEDIDAS_INGRESOS`, `RECIBIDAS_GASTOS`, `BIENES-INVERSIÓN`, колонки — как в LSI.xlsx (заполняются известные Ledger поля, остальные пустые). Каждая запись книги — строка (IVA-часть и IRPF-часть документа — разные строки, сторно — строка с минусом); суммы — числовые ячейки XLSX (запятая — формат отображения), даты — dd/mm/yyyy. Колонка «Referencia Externa» — ключ документа и номер записи. Не заполняются в K2a: NIF и имя владельца в шапке (в Ledger нет единого источника), коды «Concepto de Ingreso/Gasto», «Tipo de Factura», «Clave de Operación», ставка и cuota soportada полученного счёта с IVA Испании (ряд 303 их не несёт).
