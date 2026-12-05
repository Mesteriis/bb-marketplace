import { currencyPlaces } from "../../../core/money.ts";
import { calculationTotal, type Calculation } from "../../../core/billing/calculation.ts";

function money(minor: string, places: number): string {
  if (!places) return minor;
  const padded = minor.padStart(places + 1, "0");
  return `${padded.slice(0, -places)}.${padded.slice(-places)}`;
}

function literal(value: string) {
  return `(${value.replace(/[()\\]/g, "\\$&")})`;
}

// Uses PDF's standard Helvetica font. Project identifiers are the registry's
// ASCII identifiers. The full original worklogs and expense details stay in the snapshot.
export function prepareInvoicePdf(value: Calculation, version: number): Buffer {
  const direct = value.kind === "calculated_direct";
  const { currency, minor } = calculationTotal(value);
  const places = currencyPlaces(currency);
  const workCurrency = direct ? currency : "RUB";
  const lines = [
    "Invoice draft",
    `Period: ${value.month} | Calculation version: ${version}`,
    `Contract: ${direct ? value.contractId : value.contract.contractId}`,
    `Contract version: ${direct ? value.versionId : value.contract.versionId}`,
    "",
    ...value.lines.flatMap(line => [
      `Project: ${line.projectId}`, `  Services: ${workCurrency} ${money("minor" in line ? line.minor : line.rubMinor, places)}`,
      ...line.rates.map(({ rate, seconds }) => `  ${seconds} sec at ${rate.currency} ${money(rate.minor, places)}/h`),
    ]),
    "",
    ...(!direct ? [
      `Rate date: ${value.fx.date} | ${value.fx.status === "official" ? "Official" : "Manually confirmed"}`,
      `EUR quote: RUB ${value.fx.rates.EUR.value} for EUR ${value.fx.rates.EUR.nominal}`,
      `Contract surcharge: RUB ${value.contract.eurSurcharge} per EUR`,
    ] : []),
    `Services: ${currency} ${money(direct ? value.servicesMinor : value.servicesEurMinor, places)}`,
    `Compensations: ${currency} ${money(direct ? value.compensationMinor : value.compensationEurMinor, places)}`,
    `Total: ${currency} ${money(minor, places)}`,
  ];
  return textPdf(lines);
}

/**
 * A plain text PDF on the standard Helvetica font: lines wrapped at 76 characters, 47 to a page. `latin1` writes the text
 * in WinAnsi (Spanish letters); a character outside it prints as «?». Without it the bytes are as the draft always was.
 */
export function textPdf(source: readonly string[], latin1 = false): Buffer {
  const lines = source.map(line => latin1 ? [...line].map(char => char.charCodeAt(0) <= 0xff ? char : "?").join("") : line)
    .flatMap(line => line.match(/.{1,76}/g) ?? [""]);
  const font = latin1 ? "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    : "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", font];
  const pages: number[] = [];
  for (let start = 0; start < lines.length; start += 47) {
    const page = objects.length + 1;
    pages.push(page);
    const stream = `BT /F1 11 Tf 14 TL 44 788 Td\n${lines.slice(start, start + 47).map(line => `${literal(line)} Tj T*`).join("\n")}\nET\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream, latin1 ? "latin1" : "utf8")} >>\nstream\n${stream}endstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(page => `${page} 0 R`).join(" ")}] >>`;
  const parts = ["%PDF-1.4\n"];
  let offset = Buffer.byteLength(parts[0]);
  const offsets = objects.map((object, index) => {
    const bytes = `${index + 1} 0 obj\n${object}\nendobj\n`;
    parts.push(bytes);
    const start = offset;
    offset += Buffer.byteLength(bytes, latin1 ? "latin1" : "utf8");
    return start;
  });
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map(start => `${String(start).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
  return Buffer.from(parts.join(""), latin1 ? "latin1" : "utf8");
}
