import { describe, expect, it } from "vitest";
import type { ConnectionInfo } from "../ports.ts";
import { confirmedAtLabel, linkReducer, LINK_TIMING } from "./connection.ts";

const T0 = Date.parse("2026-12-19T11:03:00Z"); // 12:03 Europe/Madrid
const at = (state: ConnectionInfo["state"], ms = T0): ConnectionInfo => ({ state, lastConfirmedAt: new Date(ms) });
const tick = (now: number, since = T0) => ({ type: "tick", now, since, lostAfterMs: 45_000 }) as const;

describe("переходы ConnectionState", () => {
  it("предварительные пороги: сверка 15 с, lost после 45 с", () => {
    expect(LINK_TIMING).toEqual({ refreshMs: 15_000, lostAfterMs: 45_000 });
  });
  it("до первого подтверждения — «не подключено»: сбой и тиковые часы этого не меняют", () => {
    expect(linkReducer(null, { type: "doubt" })).toBeNull();
    expect(linkReducer(null, tick(T0 + 999_999))).toBeNull();
  });
  it("не подключено → live по первому подтверждению, lastConfirmedAt = его время", () => {
    expect(linkReducer(null, { type: "confirmed", at: T0 })).toEqual(at("live"));
  });
  it("live → stale при сомнении (неудачная сверка, обрыв realtime); время подтверждения не меняется", () => {
    expect(linkReducer(at("live"), { type: "doubt" })).toEqual(at("stale"));
  });
  it("live → live: новое подтверждение двигает время", () => {
    expect(linkReducer(at("live"), { type: "confirmed", at: T0 + 15_000 })).toEqual(at("live", T0 + 15_000));
  });
  it("stale → live по подтверждению", () => {
    expect(linkReducer(at("stale"), { type: "confirmed", at: T0 + 1 })).toEqual(at("live", T0 + 1));
  });
  it("граница: 44 999 мс — ещё live, ровно 45 000 мс — уже lost", () => {
    const live = at("live");
    expect(linkReducer(live, tick(T0 + 44_999))).toBe(live);
    expect(linkReducer(live, tick(T0 + 45_000))).toEqual(at("lost"));
  });
  it("stale → lost после порога, время подтверждения сохраняется", () => {
    expect(linkReducer(at("stale"), tick(T0 + 46_000))).toEqual(at("lost"));
  });
  it("порог считается и от запуска наблюдения: переоткрытая вкладка не объявляет lost раньше 45 с", () => {
    const old = at("stale", T0 - 3_600_000);
    expect(linkReducer(old, tick(T0 + 44_999, T0))).toBe(old);
    expect(linkReducer(old, tick(T0 + 45_000, T0))).toEqual(at("lost", T0 - 3_600_000));
  });
  it("время скрытия не старит: при 300 мс скрытия порог — 45 300 мс, от подтверждения и от начала наблюдения", () => {
    const live = at("live");
    expect(linkReducer(live, { ...tick(T0 + 45_299), hiddenMs: 300 })).toBe(live);
    expect(linkReducer(live, { ...tick(T0 + 45_300), hiddenMs: 300 })).toEqual(at("lost"));
    const old = at("stale", T0 - 3_600_000);
    expect(linkReducer(old, { ...tick(T0 + 45_299, T0), hiddenMs: 300 })).toBe(old);
    expect(linkReducer(old, { ...tick(T0 + 45_300, T0), hiddenMs: 300 })).toEqual(at("lost", T0 - 3_600_000));
  });
  it("подтверждение «из будущего» (часы назад) стареет от начала наблюдения, а не ждёт этого времени", () => {
    const ahead = at("stale", T0 + 3_600_000);
    expect(linkReducer(ahead, tick(T0 + 44_999, T0))).toBe(ahead);
    expect(linkReducer(ahead, tick(T0 + 45_000, T0))).toEqual(at("lost", T0 + 3_600_000));
  });
  it.each(["live", "lost"] as const)("начало и конец наблюдения: %s → stale, время подтверждения сохраняется", (state) => {
    expect(linkReducer(at(state), { type: "unobserved" })).toEqual(at("stale"));
  });
  it("начало и конец наблюдения: «не подключено» остаётся, stale — тот же объект", () => {
    expect(linkReducer(null, { type: "unobserved" })).toBeNull();
    const stale = at("stale");
    expect(linkReducer(stale, { type: "unobserved" })).toBe(stale);
  });
  it("lost не возвращается в stale и не меняется от тиков; выходит только по подтверждению", () => {
    const lost = at("lost");
    expect(linkReducer(lost, { type: "doubt" })).toBe(lost);
    expect(linkReducer(lost, tick(T0 + 999_999))).toBe(lost);
    expect(linkReducer(lost, { type: "confirmed", at: T0 + 100_000 })).toEqual(at("live", T0 + 100_000));
  });
  it("без изменения возвращается тот же объект (подписчики не перерисовываются)", () => {
    const stale = at("stale");
    expect(linkReducer(stale, { type: "doubt" })).toBe(stale);
    expect(linkReducer(stale, tick(T0 + 10))).toBe(stale);
  });
});

describe("время последнего подтверждения в плашке", () => {
  const label = (at: string, now: string, zone: string) => confirmedAtLabel(new Date(at), Date.parse(now), zone);
  it("тот же день — часы и минуты в заданном поясе", () => {
    expect(label("2026-01-15T03:03:00Z", "2026-01-15T03:04:00Z", "Asia/Tokyo")).toBe("12:03");
    expect(label("2026-01-15T03:03:00Z", "2026-01-15T03:04:00Z", "Europe/Madrid")).toBe("04:03");
  });
  it("день определяется по поясу отображения: в Токио уже 16 января, в Мадриде тот же день", () => {
    expect(label("2026-01-15T14:30:00Z", "2026-01-15T15:30:00Z", "Asia/Tokyo")).toBe("15.01.2026, 23:30");
    expect(label("2026-01-15T14:30:00Z", "2026-01-15T15:30:00Z", "Europe/Madrid")).toBe("15:30");
  });
  it("другой день — с датой: «12:03» вчера не выдаётся за сегодняшнее", () => {
    expect(label("2026-12-19T11:03:00Z", "2026-12-20T11:03:00Z", "Europe/Madrid")).toBe("19.12.2026, 12:03");
  });
});
