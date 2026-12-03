/** Kopecks as «1 249,50 ₽» with plain spaces: for messages, where the screen's money format is not at hand. */
export function rubles(minor: string | bigint) {
  const value = BigInt(minor);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${negative ? "-" : ""}${whole},${digits.slice(-2)} ₽`;
}

/** Parses «42 500,00» (spaces of any kind between thousands) into kopecks. */
export function rubleMinor(text: string) {
  const match = /^(\d{1,3}(?: \d{3})*|\d+),(\d{2})$/.exec(text.replace(/[\s  ]+/gu, " ").trim());
  return match ? BigInt(match[1].replaceAll(" ", "") + match[2]).toString() : null;
}
