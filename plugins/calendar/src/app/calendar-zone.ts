export const ZONES = [
  { id: "Europe/Madrid", label: "Центральная Европа" },
  { id: "Europe/Moscow", label: "Москва" },
  { id: "Asia/Yerevan", label: "Армения" },
  { id: "Etc/GMT-2", label: "Фиксированный UTC+2" },
];

const formatters = new Map<string, Intl.DateTimeFormat>();
function wallClock(value: Date | string, zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    formatters.set(zone, formatter);
  }
  return formatter.format(new Date(value)).replace(" ", "T");
}
export function zoneDay(value: Date | string, zone: string) {
  return wallClock(value, zone).slice(0, 10);
}
export function zoneTime(value: Date | string, zone: string) {
  return wallClock(value, zone).slice(11, 16);
}
export function zoneLabel(zone: string, value: Date) {
  const name = ZONES.find(item => item.id === zone)?.label ?? zone;
  if (zone === "Etc/GMT-2") return name;
  const offset = new Intl.DateTimeFormat("en", {timeZone: zone, timeZoneName: "shortOffset"})
    .formatToParts(value).find(part => part.type === "timeZoneName")!.value.replace("GMT", "UTC");
  return name + " (" + offset + ")";
}

export function zonedInstant(input: string, zone: string, preferred?: string): string {
  const target = Date.parse(input + "Z");
  if (!Number.isFinite(target)) throw Error("Проверьте дату и время.");
  if (preferred && wallClock(preferred, zone) === input) return new Date(preferred).toISOString();
  // Try the offsets on either side of a daylight-saving transition.
  for (const delta of [-86400000, 86400000]) {
    const probe = new Date(target + delta);
    const offset = Date.parse(wallClock(probe, zone) + "Z") - probe.getTime();
    const candidate = new Date(target - offset);
    if (wallClock(candidate, zone) === input) return candidate.toISOString();
  }
  throw Error("В выбранном часовом поясе такого местного времени нет. Выберите другой час.");
}
