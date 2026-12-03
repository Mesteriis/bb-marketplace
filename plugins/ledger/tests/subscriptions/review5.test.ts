// Review 5 of slice 2: a manual subscription beside a found one, the cost of manual templates, a client gone from the
// registry (synthetic).
import assert from "node:assert/strict";
import { test } from "node:test";
import { forecast } from "../../src/core/subscriptions/forecast.ts";
import type { Charge, Decision } from "../../src/core/subscriptions/model.ts";
import { resolveSubscriptions } from "../../src/core/subscriptions/resolve.ts";

let sequence = 0;
function charge(date: string, minor: number, description: string): Charge {
  sequence++;
  return { account: "acct-es", id: `r5-${String(sequence).padStart(6, "0")}`, date, minor: `-${minor}`, currency: "EUR", description,
    region: "ES", sphere: "personal", category: null };
}
const months = (day: number) => ["06", "07", "08", "09", "10", "11"].map(month => `2026-${month}-${String(day).padStart(2, "0")}`);
const manual = (id: string, title: string, extra: Partial<Extract<Decision, { kind: "manual" }>>): Decision => ({
  id, kind: "manual", title, minor: "1399", currency: "EUR", region: "ES", period: "month", nextDate: "2026-12-05",
  sphere: "personal", category: null, ...extra,
});

test("1: ручная без шаблона рядом с найденной того же получателя в её границах забирает её списания — одна строка и один платёж", () => {
  const rows = months(5).map(date => charge(date, 1399, "NETFLIX.COM"));
  const result = resolveSubscriptions(rows, [manual("5f0c1d6e-0000-4000-8000-0000000000e1", "Netflix", {})], "2026-12-01");
  assert.deepEqual(result.map(row => [row.title, row.origin, row.operations.length, row.duplicateOf]), [["Netflix", "manual", 6, null]]);
  assert.deepEqual(forecast(result, "2026-12-01", "30d").payments.map(row => [row.title, row.date]), [["Netflix", "2026-12-05"]]);
});

test("1: ручная с шаблоном, чьи границы не совпали, — отметка «возможно, дубль найденной», в прогнозе одна строка", () => {
  const rows = months(20).map(date => charge(date, 1199, "Spotify"));
  const result = resolveSubscriptions(rows, [manual("5f0c1d6e-0000-4000-8000-0000000000e2", "Spotify вручную",
    { match: { kind: "contains", text: "spotify" }, minMinor: "1300", minor: "1399", nextDate: "2026-12-20" })], "2026-12-01");
  const found = result.find(row => row.origin === "detected")!;
  assert.deepEqual(result.map(row => [row.title, row.origin, row.operations.length, row.duplicateOf]), [
    ["Spotify", "detected", 6, null],
    ["Spotify вручную", "manual", 0, { id: found.id, title: "Spotify" }],
  ]);
  assert.deepEqual(forecast(result, "2026-12-01", "30d").payments.map(row => [row.title, row.minor]), [["Spotify", "1199"]]);
});

test("1: ручная без истории другого получателя остаётся в прогнозе без отметки", () => {
  const rows = months(20).map(date => charge(date, 1199, "Spotify"));
  const result = resolveSubscriptions(rows, [manual("5f0c1d6e-0000-4000-8000-0000000000e3", "Синтетический VPN",
    { minor: "499", nextDate: "2026-12-10" })], "2026-12-01");
  assert.deepEqual(result.map(row => [row.title, row.duplicateOf]), [["Синтетический VPN", null], ["Spotify", null]]);
  assert.deepEqual(forecast(result, "2026-12-01", "30d").payments.map(row => row.title), ["Синтетический VPN", "Spotify"]);
});

test("2: 20 ручных шаблонов с днём добавляют к пересчёту 20 000 операций не больше 20 мс", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const iso = (offset: number) => new Date(Date.UTC(2025, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
  const rows: Charge[] = [];
  const names = Array.from({ length: 150 }, (_, index) => `SYNTH${String.fromCharCode(65 + index % 26)}${String.fromCharCode(65 + Math.floor(index / 26))}Q`);
  names.forEach((name, index) => {
    for (let month = 0; month < 24; month++) {
      rows.push(charge(`${2025 + Math.floor(month / 12)}-${String(month % 12 + 1).padStart(2, "0")}-${String(1 + index % 27).padStart(2, "0")}`,
        300 + index * 17, `${name} SERVICE`));
    }
  });
  const shops = ["MERCADONA SINTESIS", "Bar Sintesis", "REPSOL ES 1234", "AMZN Mktp ES", "Glovo Sintetico", "UBER *TRIP"];
  while (rows.length < 20_000) rows.push(charge(iso(Math.floor(random() * 700)), 150 + Math.floor(random() * 8000), shops[Math.floor(random() * shops.length)]));
  const decisions = names.slice(0, 20).map((name, index) => manual(`5f0c1d6e-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
    `${name} вручную`, { match: { kind: "contains", text: name.toLowerCase() }, day: { day: 1 + index % 27, tolerance: 3 },
      minor: String(300 + index * 17), nextDate: "2027-01-01" }));
  const cost = (list: readonly Decision[]) => {
    resolveSubscriptions(rows, list, "2026-12-28");
    const times: number[] = [];
    for (let run = 0; run < 20; run++) {
      const started = process.threadCpuUsage();
      resolveSubscriptions(rows, list, "2026-12-28");
      const used = process.threadCpuUsage(started);
      times.push((used.user + used.system) / 1000);
    }
    return Math.min(...times);
  };
  const withManual = resolveSubscriptions(rows, decisions, "2026-12-28");
  assert.deepEqual(withManual.filter(row => row.origin === "manual").map(row => row.operations.length), Array(20).fill(24));
  const extra = cost(decisions) - cost([]);
  assert.ok(extra <= 20, `20 ручных добавили ${extra.toFixed(1)} мс`);
});

test("3: клиент «Возмещает» удалён из реестра — подписка помнит его, прогноз не считает к возмещению", () => {
  const rows = months(16).map(date => charge(date, 22900, "OpenAI Codex"));
  const decisions = [manual("5f0c1d6e-0000-4000-8000-0000000000e4", "Codex", { match: { kind: "contains", text: "openai" },
    minor: "22900", nextDate: "2026-12-16", reimbursedBy: "client-gone" })];
  const [view] = resolveSubscriptions(rows, decisions, "2026-12-01", { clients: new Set(["client-kept"]) });
  assert.deepEqual([view.reimbursedBy, view.clientGone, view.sphere], ["client-gone", true, "business"]);
  const month = forecast([view], "2026-12-01", "30d");
  assert.deepEqual(month.payments.map(row => [row.date, row.reimbursedBy]), [["2026-12-16", null]]);
  assert.deepEqual(month.totals.map(row => row.reimbursableMinor), ["0"]);
  // Without the registry at hand (core tests, old callers) nothing is gone.
  assert.equal(resolveSubscriptions(rows, decisions, "2026-12-01")[0].clientGone, false);
});
