const minute = 60000;
const two = (n: number) => String(n).padStart(2, "0");

// Шкала использует местные календарные границы, включая переходы на летнее время.
export function timeScale(origin: number, now: number, scale: number) {
  const first = new Date(origin);
  const last = new Date(now);
  const dated = first.toDateString() !== last.toDateString();
  const clock = (ms: number) => {
    const d = new Date(ms);
    const date = dated ? two(d.getDate()) + "." + two(d.getMonth() + 1) + " " : "";
    return date + two(d.getHours()) + ":" + two(d.getMinutes());
  };
  const space = dated ? 103 : 58;
  const count = Math.max(2, Math.min(7, Math.floor(scale / space) - 1));
  const minutes = (now - origin) / minute / count;
  const step = [1,2,5,10,15,30,60,120,240,480,720].find(n => n >= minutes) ?? 1440 * Math.ceil(minutes / 1440);
  const cursor = new Date(origin);
  const local = first.getHours() * 60 + first.getMinutes();
  cursor.setHours(0, Math.floor(local / step) * step, 0, 0);
  const base = cursor.getTime();
  const duration = Math.max(minute, now - base);
  const x = (time: number) => Math.round(((time - base) * scale) / duration);
  const stamps: number[] = [];
  for (let i = 0; i <= count + 2; i++) {
    const time = cursor.getTime();
    if (x(time) > scale - 2 * space) break;
    if (!stamps.length || x(time) - x(stamps[stamps.length - 1]) >= space) stamps.push(time);
    cursor.setMinutes(cursor.getMinutes() + step);
  }
  return {clock, x, stamps, space};
}
