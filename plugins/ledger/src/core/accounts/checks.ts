// Check digits of bank account numbers: IBAN (ISO 13616, mod 97) and Russian accounts (key by the bank's BIC).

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
