# Налоги Испании: IVA 303 и 349 по данным Ledger

`vatQuarter(input)` считает модель 303 одного квартала: продажи — по типу клиента из реестра (`clientTreatment`), деловые
списания — по режиму счёта поставщика (`invoiceHint` / решение владельца `invoiceDecision`), без счёта — по месту
поставщика (`supplierDecision`, ключ `payeeKey` подписок). Итог régimen general (casilla 46) считает `forecastTax`
(`vat-general`) из `src/core/tax-forecast` по записям строк; перенос a compensar (110/78/87) берётся из внесённого
владельцем результата поданной 303 прошлого квартала. `form349Of` строит 349, `reconcileYear` сверяет оценку 303 и 130
с поданным. Все числа — оценка (`review: "needs_review"`), подаёт gestoría.

## Режимы счёта поставщика

| Режим | 303 | 349 | Основание |
| --- | --- | --- | --- |
| `es_vat` — испанский IVA в счёте | к вычету 28/29 (база и IVA расхода) | — | LIVA ст. 92–94 |
| `eu_reverse` — поставщик ЕС, inversión del sujeto pasivo | начислено 10/11, к вычету 36/37 | клава I | LIVA ст. 69.Uno.1º, 84.Uno.2º |
| `eu_charged` — поставщик ЕС начислил испанский IVA без NIF-IVA покупателя | не вычитается | — | LIVA ст. 94.Tres; TJUE C-628/16 (Kreuzmayr); критерий AEAT «regularización íntegra» — сомнение, `needs_review` |
| `non_eu_reverse` — продавец вне ЕС, inversión del sujeto pasivo | начислено 12/13, к вычету 28/29 | — | LIVA ст. 84.Uno.2º |
| `no_invoice` — без выделенного IVA или без счёта | не вычитается | — | LIVA ст. 97 (право на вычет требует фактуры) |

Продажи: Испания — 21 % (07/08/09); ЕС B2B с номером НДС — prestación intracomunitaria (59, 349 клава S); третья
страна — no sujeta по правилам места оказания (ст. 69 LIVA, casilla 120). Квота — 21 % базы с округлением половины цента
вверх. База самоначисления — сумма списания в EUR (курс банка в выписке).

## Номера casillas

Сверены 2026-12-03 с инструкциями модели 303 на 2026 год: sede AEAT, «Instrucciones 2026» (периоды 02–12 и 2T–4T),
<https://sede.agenciatributaria.gob.es/Sede/todas-gestiones/impuestos-tasas/iva/modelo-303-iva-autoliquidacion_/instrucciones-2026/instrucciones-02-12-2t-4t-2026.html>.
По тексту инструкций подтверждены: 07/08/09 (21 %), 10/11 (adquisiciones intracomunitarias de bienes y servicios),
12/13 (otras operaciones con inversión del sujeto pasivo), 28–39 (deducible; 36/37 — adquisiciones intracomunitarias
corrientes), 46 (resultado régimen general), 59 (entregas intracomunitarias de bienes y servicios), 120 (no sujetas por
reglas de localización), 64, 65, 66, 110, 78, 87, 69 = 66 + 77 − 78 + 68 + 108, 71 = 69 − 70 + 109. 27 (total cuota
devengada) и 45 (total a deducir) — итоговые строки бланка. Перед следующим годом сверьте с новыми инструкциями.

## Резидентство

`residenceFor(rows, year)` — налоговое резидентство года (срез C задаёт его на экране). Без записи — резидент Испании,
`needs_review`, иностранное справочно (`includeForeign: false`). Срез A только показывает его источник.
