import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readItqOfficialRates } from "../../src/adapters/bb/billing-fx/cbr.ts";
import { importMacTowerCalendar } from "../../src/core/billing-fx/mactower-calendar.ts";

const calendar = {
  source: "MacTower: российский производственный календарь 2026",
  confirmed: true,
  // Декабрь 2026, включая перенос выходного на 31 декабря.
  days: Object.fromEntries(
    Array.from({ length: 31 }, (_, index) => {
      const day = index + 1;
      return [`2026-12-${String(day).padStart(2, "0")}`, ![5, 6, 12, 13, 19, 20, 26, 27, 31].includes(day)];
    }),
  ),
};

const url = "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/12/2026";
const usd = '<Valute ID="R01235"><NumCode>840</NumCode><CharCode>USD</CharCode><Nominal>1</Nominal><Name>Доллар США</Name><Value>80,6700</Value><VunitRate>80,6700</VunitRate></Valute>';
const eur = '<Valute ID="R01239"><NumCode>978</NumCode><CharCode>EUR</CharCode><Nominal>10</Nominal><Name>Евро</Name><Value>898,1670</Value><VunitRate>89,8167</VunitRate></Valute>';
// The official feed also contains suffixed IDs and exponential per-unit rates.
const azn = '<Valute ID="R01020A"><NumCode>944</NumCode><CharCode>AZN</CharCode><Nominal>1</Nominal><Name>Азербайджанский манат</Name><Value>47,4565</Value><VunitRate>47,4565</VunitRate></Valute>';
const irr = '<Valute ID="R01300"><NumCode>364</NumCode><CharCode>IRR</CharCode><Nominal>1000000</Nominal><Name>Иранских риалов</Name><Value>43,3854</Value><VunitRate>4,33854E-05</VunitRate></Valute>';
const xml = (rows = usd + eur, date = "30.12.2026") =>
  `<?xml version="1.0" encoding="windows-1251"?>\n<ValCurs Date="${date}" name="Foreign Currency Market">${rows}</ValCurs>`;
const response = (body: string) => new Response(Uint8Array.from(body, char => {
  const code = char.charCodeAt(0);
  return code >= 0x410 && code <= 0x44f ? code - 0x410 + 0xc0 : code;
}));

test("читает полный опубликованный XML ЦБ за 30 октября 2026 года", async () => {
  // https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/10/2026
  const sample = readFileSync(new URL("./cbr-2026-10-30.xml", import.meta.url));
  const resource = JSON.parse(readFileSync(new URL("./russian-work-calendar-2026.json", import.meta.url), "utf8"));
  const october = importMacTowerCalendar("2026-10", resource, true);
  assert.ok(october);
  const result = await readItqOfficialRates("2026-10", october, async url => {
    assert.equal(url, "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/10/2026");
    return new Response(sample);
  });
  assert.equal(result.status, "official");
  assert.equal(result.date, "2026-10-30");
  assert.deepEqual(result.rates, {
    RUB: { value: "1", nominal: 1 }, USD: { value: "80.6761", nominal: 1 }, EUR: { value: "89.8167", nominal: 1 },
  });
});

test("распознаёт USD и EUR по буквенным кодам и официальным ID при отсутствии NumCode", async () => {
  const rows = (usd + eur).replaceAll(/<NumCode>\d{3}<\/NumCode>/g, "");
  const result = await readItqOfficialRates("2026-12", calendar, async () => response(xml(rows)));
  assert.equal(result.status, "official");
  assert.deepEqual(result.rates.USD, { value: "80.6700", nominal: 1 });
  assert.deepEqual(result.rates.EUR, { value: "898.1670", nominal: 10 });
});

for (const [label, rows] of [
  ["переставленные ID USD и EUR", usd.replace("R01235", "R01239") + eur.replace("R01239", "R01235")],
  ["неизвестный ID USD", usd.replace("R01235", "R99999") + eur],
  ["цифровой код USD в строке AZN", azn.replace("944", "840") + usd + eur],
] as const) {
  test(`запрашивает подтверждение при конфликте идентификаторов: ${label}`, async () => {
    const result = await readItqOfficialRates("2026-12", calendar, async () => response(xml(rows)));
    assert.deepEqual(result, {
      status: "manual_confirmation_required", reason: "invalid_snapshot", date: "2026-12-30", source: url,
    });
  });
}

test("запрашивает последний рабочий день и сохраняет десятичные значения и номиналы", async () => {
  const calls: string[] = [];
  const result = await readItqOfficialRates("2026-12", calendar, async (input, init) => {
    calls.push(String(input));
    assert.equal(init?.redirect, "error");
    return response(xml(azn + usd + eur + irr));
  });
  assert.deepEqual(calls, [url]);
  assert.deepEqual(result, {
    status: "official", date: "2026-12-30", source: url, calendarSource: calendar.source, baseCurrency: "RUB",
    rates: { RUB: { value: "1", nominal: 1 }, USD: { value: "80.6700", nominal: 1 }, EUR: { value: "898.1670", nominal: 10 } },
  });
});

test("не обращается к ЦБ без полного подтверждённого календаря", async () => {
  const { "2026-12-01": _first, ...missingDay } = calendar.days;
  const noWorkingDays = Object.fromEntries(Object.keys(calendar.days).map(day => [day, false]));
  let calls = 0;
  const fetcher = async () => { calls++; return response(xml()); };
  for (const [month, input] of [
    ["2026-12", { ...calendar, days: missingDay }],
    ["2026-12", { ...calendar, confirmed: false }],
    ["2026-12", { ...calendar, days: noWorkingDays }],
    ["2027-12", calendar],
    ["2026-13", calendar],
  ] as const) {
    assert.deepEqual(await readItqOfficialRates(month, input, fetcher), {
      status: "manual_confirmation_required", reason: "unconfirmed_calendar",
    });
  }
  assert.equal(calls, 0);
});

test("принимает перенесённый рабочий день даже в субботу", async () => {
  const days = { ...calendar.days, "2026-12-30": false, "2026-12-29": false, "2026-12-28": false, "2026-12-26": true };
  const result = await readItqOfficialRates("2026-12", { ...calendar, days }, async input => {
    assert.equal(String(input), "https://www.cbr.ru/scripts/XML_daily.asp?date_req=26/12/2026");
    return response(xml(usd + eur, "26.12.2026"));
  });
  assert.equal(result.status, "official");
});

test("отклоняет ответ ЦБ с другой датой без запроса за предыдущий день", async () => {
  let calls = 0;
  const result = await readItqOfficialRates("2026-12", calendar, async () => {
    calls++;
    return response(xml(usd + eur, "29.12.2026"));
  });
  assert.deepEqual(result, {
    status: "manual_confirmation_required", reason: "date_mismatch", date: "2026-12-30", source: url,
  });
  assert.equal(calls, 1);
});

test("запрашивает ручное подтверждение при неполном, неоднозначном или повреждённом XML", async () => {
  for (const body of [
    xml(usd), xml(usd + eur + eur.replace('ID="R01239"', 'ID="R99999"')),
    xml(usd + eur.replace("<Nominal>10", "<Nominal>0")),
    xml(usd.replace("80,6700", "0,0000") + eur), xml(usd.replace("80,6700", "-80,6700") + eur),
    xml(usd.replace("<Value>", "<Value>99,0000</Value><Value>") + eur),
    xml(usd.replace("<NumCode>840", "<NumCode>978") + eur),
    xml().replace('Date="30.12.2026"', 'Date="30.12.2026" Date="29.12.2026"'),
    xml().replace("<Name>Евро</Name>", "<Name><Unexpected/></Name>"),
    `<!DOCTYPE ValCurs>${xml()}`, xml().repeat(2), "<html>Ошибка</html>",
  ]) {
    assert.deepEqual(await readItqOfficialRates("2026-12", calendar, async () => response(body)), {
      status: "manual_confirmation_required", reason: "invalid_snapshot", date: "2026-12-30", source: url,
    });
  }
});

test("возвращает отказ при недоступном источнике", async () => {
  for (const fetcher of [
    async () => new Response(null, { status: 503 }),
    async () => { throw new Error("offline"); },
  ]) {
    assert.deepEqual(await readItqOfficialRates("2026-12", calendar, fetcher), {
      status: "manual_confirmation_required", reason: "source_unavailable", date: "2026-12-30", source: url,
    });
  }
});

test("отклоняет слишком большой снимок и обрыв при чтении", async () => {
  const oversized = await readItqOfficialRates("2026-12", calendar, async () =>
    response(xml() + " ".repeat(128 * 1024)));
  assert.deepEqual(oversized, {
    status: "manual_confirmation_required", reason: "invalid_snapshot", date: "2026-12-30", source: url,
  });

  const interrupted = await readItqOfficialRates("2026-12", calendar, async () =>
    new Response(new ReadableStream({
      pull(controller) { controller.error(new Error("offline")); },
    })));
  assert.deepEqual(interrupted, {
    status: "manual_confirmation_required", reason: "source_unavailable", date: "2026-12-30", source: url,
  });
});

test("сохраняет точный курс за номинал, когда курс за единицу содержит больше четырёх знаков", async () => {
  const quote = eur.replace("898,1670", "898,1671").replace("89,8167", "089,816710");
  const result = await readItqOfficialRates("2026-12", calendar, async () => response(xml(usd + quote)));
  assert.equal(result.status, "official");
  assert.deepEqual(result.rates.EUR, { value: "898.1671", nominal: 10 });
});

for (const perUnit of ["0,0000", "89,8168", "89,816700000000001"]) {
  test(`запрашивает подтверждение при Nominal=10 и противоречивом VunitRate=${perUnit}`, async () => {
    const quote = eur.replace("89,8167", perUnit);
    const result = await readItqOfficialRates("2026-12", calendar, async () => response(xml(usd + quote)));
    assert.deepEqual(result, {
      status: "manual_confirmation_required", reason: "invalid_snapshot", date: "2026-12-30", source: url,
    });
  });
}
