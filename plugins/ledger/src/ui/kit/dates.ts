/** Russian month and day text for Ledger controls; ids stay ISO (`2026-11`, `2026-11-02`). */
const months = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

export function isMonthId(value: string) {
  return /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function monthTitle(id: string) {
  if (!isMonthId(id)) return id;
  return `${months[Number(id.slice(5, 7)) - 1]} ${id.slice(0, 4)}`;
}

export function shiftMonth(id: string, delta: number) {
  const index = Number(id.slice(0, 4)) * 12 + Number(id.slice(5, 7)) - 1 + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
}

export function formatDay(value: string) {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

/** Digits typed into a day field become `дд.мм.гггг`; text in another shape is left to the owner. */
export function maskDay(text: string) {
  if (!/^[0-9]+$|^[0-9]{2}\.[0-9]*$|^[0-9]{2}\.[0-9]{2}\.[0-9]*$/.test(text)) return text;
  const digits = text.replaceAll(".", "").slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join(".");
}

function validDay(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year > 0 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** `дд.мм.гггг` or a pasted ISO day; undefined for anything else. */
export function parseDay(text: string): string | undefined {
  const trimmed = text.trim();
  const russian = /^([0-9]{2})\.([0-9]{2})\.([0-9]{4})$/.exec(trimmed);
  const iso = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(trimmed);
  const [year, month, day] = russian ? [russian[3], russian[2], russian[1]] : iso ? [iso[1], iso[2], iso[3]] : [];
  if (!year || !month || !day || !validDay(Number(year), Number(month), Number(day))) return undefined;
  return `${year}-${month}-${day}`;
}

/** `4 квартал 2026` for a month id of the quarter. */
export function quarterTitle(id: string) {
  const [year, month] = id.split("-").map(Number);
  return `${Math.ceil(month / 3)} квартал ${year}`;
}

/** The first month of the quarter `delta` quarters away from the month's quarter. */
export function shiftQuarter(id: string, delta: number) {
  const [, month] = id.split("-").map(Number);
  return shiftMonth(id, (Math.ceil(month / 3) - 1) * 3 + 1 - month + delta * 3);
}
