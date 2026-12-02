import type { Calculation } from "../../../core/billing/calculation.ts";

function money(minor: string): string {
  const padded = minor.padStart(3, "0");
  return `${padded.slice(0, -2)}.${padded.slice(-2)}`;
}

function literal(value: string) {
  return `(${value.replace(/[()\\]/g, "\\$&")})`;
}

// Uses PDF's standard Helvetica font. Project identifiers are the registry's
// ASCII identifiers. The full original worklogs and expense details stay in the snapshot.
export function prepareInvoicePdf(value: Calculation, version: number): Buffer {
  const lines = [
    "Invoice draft - ITQ",
    `Period: ${value.month} | Calculation version: ${version}`,
    `Contract: ${value.contract.contractId}`,
    `Contract version: ${value.contract.versionId}`,
    "",
    ...value.lines.flatMap(line => [
      `Project: ${line.projectId}`, `  Services: RUB ${money(line.rubMinor)}`,
      ...line.rates.map(({ rate, seconds }) => `  ${seconds} sec at RUB ${money(rate.minor)}/h`),
    ]),
    "",
    `Rate date: ${value.fx.date} | ${value.fx.status === "official" ? "Official" : "Manually confirmed"}`,
    `EUR quote: RUB ${value.fx.rates.EUR.value} for EUR ${value.fx.rates.EUR.nominal}`,
    `Contract surcharge: RUB ${value.contract.eurSurcharge} per EUR`,
    `Services: EUR ${money(value.servicesEurMinor)}`,
    `Compensations: EUR ${money(value.compensationEurMinor)}`,
    `Total: EUR ${money(value.totalEurMinor)}`,
  ].flatMap(line => line.match(/.{1,76}/g) ?? [""]);
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const pages: number[] = [];
  for (let start = 0; start < lines.length; start += 47) {
    const page = objects.length + 1;
    pages.push(page);
    const stream = `BT /F1 11 Tf 14 TL 44 788 Td\n${lines.slice(start, start + 47).map(line => `${literal(line)} Tj T*`).join("\n")}\nET\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(page => `${page} 0 R`).join(" ")}] >>`;
  const parts = ["%PDF-1.4\n"];
  let offset = Buffer.byteLength(parts[0]);
  const offsets = objects.map((object, index) => {
    const bytes = `${index + 1} 0 obj\n${object}\nendobj\n`;
    parts.push(bytes);
    const start = offset;
    offset += Buffer.byteLength(bytes);
    return start;
  });
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map(start => `${String(start).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
  return Buffer.from(parts.join(""));
}
