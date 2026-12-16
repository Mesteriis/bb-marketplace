/** Decimal megabytes (1 МБ = 1 000 000 bytes), one digit at most, Russian decimal comma. */
export function formatMb(bytes: number): string {
  const tenths = Math.round(bytes / 100_000);
  const whole = Math.trunc(tenths / 10);
  const fraction = tenths % 10;
  return `${fraction === 0 ? whole : `${whole},${fraction}`} МБ`;
}
