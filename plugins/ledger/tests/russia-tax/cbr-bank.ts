// A stand-in for www.cbr.ru as it answers (the coordinator's three requests to the real bank, 08.12.2026): XML_daily.asp
// for a day gives the latest rate set not after it — a weekend gives the Friday's (06.12 → 05.12) — and for a day not
// come yet the latest one published (20.12 → 09.12, tomorrow's being published today). The rates are the synthetic copy
// of 30.10.2026 (EUR 89,8167 ₽) under the date the bank states. Synthetic data only.
import { readFileSync } from "node:fs";

const xml = readFileSync(new URL("../billing-fx/cbr-2026-10-30.xml", import.meta.url));
const at = xml.indexOf(Buffer.from("30.10.2026"));

/** The XML of the given day (DD.MM.YYYY) — the fixture with its date. */
export function cbrXml(stated: string) {
  const copy = Buffer.from(xml);
  copy.write(stated, at, "latin1");
  return copy;
}

const iso = (stated: string) => stated.split(".").reverse().join("-");
const requested = (url: string) => /date_req=(\d{2})\/(\d{2})\/(\d{4})/u.exec(url)!.slice(1).reverse().join("-");

/** The bank with these days published (DD.MM.YYYY): the latest not after the day asked, else the latest of all. */
export function cbrBank(published: readonly string[]) {
  const days = [...published].sort((a, b) => iso(a).localeCompare(iso(b)));
  return (url: string) => {
    const day = requested(url);
    const stated = [...days].reverse().find(item => iso(item) <= day) ?? days.at(-1)!;
    const future = iso(days.at(-1)!) < day;
    return new Response(cbrXml(future ? days.at(-1)! : stated), { status: 200 });
  };
}
