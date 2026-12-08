// Check digits of bank account numbers: IBAN (ISO 13616, mod 97) and Russian accounts (key by the bank's BIC).

/** The length of an IBAN by its country (ISO 13616 registry). */
export const ibanLengths: Record<string, number> = { AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21,
  CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27,
  GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25,
  MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22,
  RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30 };

/** IBAN without spaces, in upper case. */
export const compactIban = (value: string) => value.replace(/\s+/g, "").toUpperCase();

export function validIban(value: string) {
  const iban = compactIban(value);
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /[0-9]/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

export const validBic = (value: string) => /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value);

const weights = [7, 1, 3];

/** The Bank of Russia key: the weighted sum of the 3-digit prefix and the 20-digit account ends in zero. */
function keyed(prefix: string, account: string) {
  if (!/^[0-9]{20}$/.test(account)) return false;
  const digits = prefix + account;
  let sum = 0;
  for (let index = 0; index < digits.length; index++) sum += Number(digits[index]) * weights[index % 3];
  return sum % 10 === 0;
}

export const validRuBik = (bik: string) => /^04[0-9]{7}$/.test(bik);

/** A settlement account, checked with the last three digits of the BIC. */
export const validRuAccount = (account: string, bik: string) => validRuBik(bik) && keyed(bik.slice(6), account);

/** A correspondent account, checked with «0» and the 5th–6th digits of the BIC. */
export const validRuCorrespondent = (account: string, bik: string) =>
  validRuBik(bik) && account.startsWith("301") && keyed("0" + bik.slice(4, 6), account);
