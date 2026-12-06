// What Ledger does not count for Spain: obligations it gives no ready declaration for. Text and the official AEAT pages only
// (checked 2026-12-06); thresholds and who must file are the accountant's word.

export type NotCounted = { models: string; text: string; links: readonly { label: string; url: string }[] };

const sede = (code: string) => `https://sede.agenciatributaria.gob.es/Sede/procedimientoini/${code}.shtml`;

export const notCounted: readonly NotCounted[] = [
  { models: "111 / 190", text: "Удержания IRPF с зарплат и гонораров, которые платите вы (квартальная 111 и годовая сводка 190). Проверить с бухгалтером.",
    links: [{ label: "Модель 111", url: sede("GH01") }, { label: "Модель 190", url: sede("GI10") }] },
  { models: "115 / 180", text: "Удержания IRPF с аренды помещения для деятельности, когда аренда подлежит удержанию (квартальная 115 и годовая 180). Проверить с бухгалтером.",
    links: [{ label: "Модель 115", url: sede("GH02") }, { label: "Модель 180", url: sede("GI00") }] },
  { models: "347", text: "Годовая декларация операций с контрагентами выше порога. Проверить с бухгалтером.",
    links: [{ label: "Модель 347", url: sede("GI27") }] },
  { models: "390", text: "Годовая сводка IVA к поданным 303. Проверить с бухгалтером.", links: [{ label: "Модель 390", url: sede("G412") }] },
  { models: "036", text: "Регистрация и изменения в реестре (alta, смена данных, режима IVA или IRPF, baja). Проверить с бухгалтером.",
    links: [{ label: "Модель 036", url: sede("G322") }] },
  { models: "720 / 721", text: "Активы и криптовалюта за рубежом выше порога (информационные декларации). Проверить с бухгалтером.",
    links: [{ label: "Модель 720", url: sede("GI34") }, { label: "Модель 721", url: sede("GI55") }] },
  { models: "Libros registro", text: "Книги учёта доходов, расходов и основных средств (IRPF и IVA) в установленном формате. Проверить с бухгалтером.",
    links: [{ label: "Книги учёта IRPF", url: "https://sede.agenciatributaria.gob.es/Sede/irpf/Obligaciones.html" }] },
];
