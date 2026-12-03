// ZenMoney sends amounts as Double. Ledger keeps minor units as decimal strings: the Double's shortest decimal form
// (what `String` prints) is rounded half away from zero to the currency's digits, so 0.1 + 0.2 is 30 cents.
const zeroDigits = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "PYG", "UGX", "XAF", "XOF", "XPF", "KMF", "GNF", "RWF", "VUV", "DJF", "BIF"]);
const threeDigits = new Set(["BHD", "KWD", "OMR", "JOD", "TND", "IQD", "LYD"]);

export function currencyDigits(currency: string) {
  return zeroDigits.has(currency) ? 0 : threeDigits.has(currency) ? 3 : 2;
}

export function minorOf(value: number, currency: string): string {
  if (!Number.isFinite(value)) throw new Error("Некорректная сумма ZenMoney.");
  const [mantissa, exponent = "0"] = String(Math.abs(value)).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  let digits = whole + fraction;
  let point = whole.length + Number(exponent) + currencyDigits(currency);
  if (point < 1) {
    digits = "0".repeat(1 - point) + digits;
    point = 1;
  }
  if (point > digits.length) digits = digits.padEnd(point, "0");
  const truncated = BigInt(digits.slice(0, point));
  const rounded = Number(digits[point] ?? "0") >= 5 ? truncated + 1n : truncated;
  return (value < 0 && rounded !== 0n ? "-" : "") + rounded.toString();
}

/** Minor units as a plain decimal («1000», USD → «10.00»). */
export function decimalOf(minor: string, currency: string) {
  const digits = currencyDigits(currency);
  const negative = minor.startsWith("-");
  const plain = (negative ? minor.slice(1) : minor).padStart(digits + 1, "0");
  const text = digits ? `${plain.slice(0, -digits)}.${plain.slice(-digits)}` : plain;
  return negative ? `-${text}` : text;
}
