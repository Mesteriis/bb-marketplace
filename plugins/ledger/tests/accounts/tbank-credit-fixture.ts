// A synthetic T-Bank credit card statement («Bank Statement» with «About the product»); every value is invented.
import { page, syntheticPdf } from "../payroll/pdf-fixture.ts";

const header = [
  "Date and time", "of the transaction", "Date of processing", "of the transaction",
  "Transaction amount", "and its currency", "Transaction amount", "in the card currency",
  "Transaction description Card", "number",
];
const footer = [
  "«TBank» universal license of Bank of Russia No 0000 c/a 30101810000000000000 Main Department Bank of Russia",
  "BIC 044525000 TIC 7710000000 CRR 771301001",
];

/** `split` puts every header label and its value on separate lines, as another text extraction may. */
export function creditPages({ account = "47427810400000005678", contract = "0123456789", split = false } = {}) {
  const product = split
    ? ["About the product", "Date of conclusion of the contract:", "03.09.2026", "Contract number:", contract,
      "Personal account number:", account, "Amount of available balance as 03.12.2026:", "342 914.21 ₽"]
    : ["About the product", "Date of conclusion of the contract: 03.09.2026", `Contract number: ${contract}`,
      `Personal account number: ${account}`, "Amount of available balance as 03.12.2026: 342 914.21 ₽"];
  return [
    [
      "TBANK", "Synthetic bank address", "TEL.: +7 (495) 000 0000, TBANK.RU", "Bank Statement", "№ 1a2b3c4d",
      "Testov Test Testovich", "03.12.2026", "Home address: 1 Synthetic street",
      "Series: 0000 Date of issue: 01.01.2000 Code: 000-000", "Number: 000000", "Passport issued by: Synthetic office",
      "Registration address: 1 Synthetic street", ...product,
      "Movement of funds for the period from 03.06.2026 to 03.12.2026", ...header,
      "20.11.2026", "14:05", "20.11.2026", "14:05", ["+50 000.00 ₽", "+50 000.00 ₽", "Intrabank transfer from"],
      "contract 0000000000", "1234",
      "16.11.2026", "23:30", "16.11.2026", "23:30", ["-4 626.68 ₽", "-4 626.68 ₽", "Bank service payment", "—"],
      ...footer, "1",
    ],
    [
      ...header,
      "14.09.2026", "15:00", "14.09.2026", "15:16", ["-49 998.00 ₽", "-49 998.00 ₽", "Payment in SHOP_S163"],
      "Voronezh RUS", "1234",
      "03.09.2026", "14:40", "03.09.2026", "14:55", ["-132 961.00 ₽", "-132 961.00 ₽", "Payment in SOME SHOP"],
      "LONG NAME Voronezh RUS", "1234",
      ...footer, "2",
    ],
    [
      "Replenishment:", "Expenses:", "50 000,00 ₽", "187 585,68 ₽", "Best regards,", "Head of Back-office Department",
      ...footer, "3",
    ],
  ] as const;
}

export const creditLines = (options?: Parameters<typeof creditPages>[0]) =>
  creditPages(options).flat().map(line => typeof line === "string" ? line : line.join(" "));

export const creditPdf = (options?: Parameters<typeof creditPages>[0]) =>
  syntheticPdf(creditPages(options).map(lines => page(lines)));
