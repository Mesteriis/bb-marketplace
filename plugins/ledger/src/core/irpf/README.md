# IRPF: вычеты, основные средства, модель 100

Срез B части 6 «Налоги Испании». Всё — оценка (`review: "needs_review"`), подаёт gestoría (PBA).

## Вычеты (`deductions.ts`)

`irpfDeductions(input)` берёт строки покупок 303 среза A (`purchaseRows` из `src/core/spain-tax/quarter.ts`) — каждый
счёт поставщика и списание без счёта входят один раз — и считает расход IRPF = база строки:

| Режим счёта | Расход IRPF |
| --- | --- |
| `es_vat` | база без IVA (IVA вычтен в 303) |
| `eu_reverse`, `foreign_reverse` | сумма счёта (самоначисленный IVA начислен и вычтен) |
| `eu_charged`, `no_invoice`, счёт с IVA без суммы IVA, без счёта | полная сумма (IVA не вычтен) |
| валюта без суммы в EUR | не считается |

Вне IVA, но расход: RETA и комиссии банка autónomo (`scope.ts`); списание, за которым стоит расход Ledger (связь или
тот же поставщик, сумма, ±5 дней), второй строки не даёт. Возмещаемые клиентом — только по отметкам компенсаций
расходов Ledger: в счёте клиенту — брутто (ст. 28.1 LIRPF → правила IS), «компенсировано» вне счёта — нетто 0, без
отметки получения — расход полностью с пометкой; возвраты поставщиков в возмещения не идут. Амортизация — не раньше начала деятельности (alta). Расход, ставший основным средством, уходит из суммы, вместо него —
амортизация. `taxDeductions` отдаёт налоговой цели 130 строки по датам и амортизацию на любой день.

## Основные средства (`assets.ts`)

Tabla de amortización simplificada, Orden de 27 de marzo de 1998 (BOE-A-1998-7200,
<https://www.boe.es/buscar/act.php?id=BOE-A-1998-7200>); AEAT, «Tabla de amortización simplificada»
(<https://sede.agenciatributaria.gob.es/Sede/ayuda/manuales-videos-folletos/manuales-practicos/folleto-actividades-economicas/3-impuesto-sobre-renta-personas-fisicas/3_5-estimacion-directa-simplificada/3_5_4-tabla-amortizacion-simplificada.html>).
Группы 1–6: 3 %/68, 10 %/20, 12 %/18, 16 %/14, 26 %/10 (equipos para tratamiento de la información), 30 %/8.
Сверено 2026-12-04. Применяется максимальный коэффициент; амортизация по дням в эксплуатации (ввод включительно), не
больше остатка, половина цента вверх. Новое до 300 € за единицу — целиком в году ввода, до 25 000 € в год (ст. 12.3.e
Ley 27/2014 LIS, в IRPF через ст. 28.1 LIRPF). Ускоренная амортизация ERD (ст. 103 LIS) не применяется — ждёт PBA.

## Модель 100 (`annual.ts`, `scales.ts`)

- Gastos de difícil justificación 2026: 10 %, не больше 3 000 € (DA 67 LIRPF, RDL 43/2026, BOE-A-2026-24701) —
  `simplifiedAllowance` из `tax-forecast`. AEAT («Novedades 2026») связывает 10 % для 2026 и с RDL 22/2026 (01.09.2026);
  RDL 43/2026 ждёт convalidación в Конгрессе — после неё перепроверить (ждёт PBA).
- Шкала государства (ст. 63.1 LIRPF): 9,5 % до 12 450; 12 % до 20 200; 15 % до 35 200; 18,5 % до 60 000; 22,5 % до
  300 000; 24,5 % свыше. Mínimo del contribuyente 5 550 € (ст. 57 LIRPF).
- Шкала Каталонии (ст. 611-1 libro sexto del Codi tributari de Catalunya, Decret Legislatiu 1/2024, в редакции
  Decret-llei 5/2025, с 2025 года): 9,5 % до 12 500; 12,5 % до 22 000; 16 % до 33 000; 19 % до 53 000; 21,5 % до
  90 000; 23,5 % до 120 000; 24,5 % до 175 000; 25,5 % свыше (накопленные квоты 1 187,50 / 2 375 / 4 135 / 7 935 /
  15 890 совпадают с таблицей Hacienda «Tributación autonómica. Medidas 2026»,
  <https://www.hacienda.gob.es/sgfal/financiacionterritorial/autonomica/capitulo-iv-tributacion-autonomica-2026.pdf>;
  AEAT, «Manual práctico Renta 2025 — Comunidad Autónoma de Cataluña»). Особый минимум Каталонии для малых баз не
  применяется — ждёт PBA. Сверено 2026-12-04.
- Cuota íntegra = escala(base) − escala(mínimo) по каждой шкале; минус поданные авансы 130 архива AEAT и удержания.
- Доход из России не входит; при `includeForeign` резидентства года — справочная строка: rendimiento del trabajo =
  доход − 2 000 € (ст. 19.2.f), зачёт ст. 80 LIRPF = меньшее из налога России и средней ставки × доход.
- Другие годы шкал не имеют: оценка «не считается». Перед 2027 сверьте шкалы и DA 67.

## Ставка 2027

Поле владельца `advanceRatePercent` (19/20) в решениях года; `tax-forecast` `irpf-direct` принимает его как
`ownerRatePercent` только для 2027 без сравнения с 2025 годом.
